# This software is licensed under a dual-license model:
# 1. Under the Affero General Public License (AGPL) for open-source use.
# 2. With additional terms tailored to individual users (e.g., traders and investors):
#
#    - Individual users may use this software for personal profit (e.g., trading/investing)
#      without releasing proprietary strategies.
#
#    - Redistribution, public tools, or commercial use require compliance with AGPL
#      or a commercial license. Contact: license@tradiny.com
#
# For full details, see the LICENSE.md file in the root directory of this project.

"""Minimal async Binance spot client used by the BinanceProvider.

This replaces the ``python-binance`` dependency. It speaks only to the public
market-data endpoints Tradiny actually uses (klines + exchange info) over
``httpx2`` (HTTP/2), and streams klines over the ``websockets`` asyncio client.

The public kline / exchangeInfo endpoints are unauthenticated, so the API key /
secret are accepted for signature compatibility but not required for the calls
made here.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from typing import Any, Callable, TypedDict, cast, override

import httpx2
import websockets
from websockets.asyncio.client import connect as ws_connect

from app_types import RawKline, Stream


class SymbolInfo(TypedDict):
    """One symbol entry of Binance's exchangeInfo document. Only the fields
    the provider reads are declared; the exchange returns many more."""

    symbol: str
    status: str
    baseAsset: str
    quoteAsset: str


class ExchangeInfo(TypedDict):
    """The spot exchangeInfo document: {"symbols": [SymbolInfo, ...]}."""

    symbols: list[SymbolInfo]


class KlineEvent(TypedDict):
    """One kline frame of Binance's websocket stream. The "k" object carries
    the open time (ms) and the OHLCV prices/volume as strings."""

    e: str  # event type, "kline" for kline frames
    k: KlinePayload


class KlinePayload(TypedDict):
    t: str  # open time (ms)
    o: str  # open price
    h: str  # high price
    l: str  # low price
    c: str  # close price
    v: str  # volume


# The decoded JSON body of a Binance REST response. Venue responses nest
# arbitrarily (lists of lists of scalars for klines, objects for exchangeInfo),
# so the value type stays open at this boundary; callers cast to the concrete
# document shape they expect.
JSONBody = object


SPOT_API_BASE = "https://api.binance.com"
SPOT_STREAM_URL = "wss://stream.binance.com:9443"

# Binance kline intervals -> milliseconds. Kept explicit so we do not depend on
# dateparser / python-binance to translate an interval string.
_INTERVAL_MS = {
    "1s": 1000,
    "1m": 60 * 1000,
    "3m": 3 * 60 * 1000,
    "5m": 5 * 60 * 1000,
    "15m": 15 * 60 * 1000,
    "30m": 30 * 60 * 1000,
    "1h": 60 * 60 * 1000,
    "2h": 2 * 60 * 60 * 1000,
    "4h": 4 * 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "8h": 8 * 60 * 60 * 1000,
    "12h": 12 * 60 * 60 * 1000,
    "1d": 24 * 60 * 60 * 1000,
    "3d": 3 * 24 * 60 * 60 * 1000,
    "1w": 7 * 24 * 60 * 60 * 1000,
    "1M": 30 * 24 * 60 * 60 * 1000,
}


def interval_to_milliseconds(interval: str) -> int | None:
    """Return the interval length in milliseconds, or None if unknown."""
    return _INTERVAL_MS.get(interval)


def _parse_datetime(value: str | int | float | None) -> int | None:
    """Parse a start/end time query into epoch milliseconds.

    Accepts "now UTC", an ISO-8601-ish string ("2024-01-01 00:00:00") or an
    int/str epoch in milliseconds. Returns None when the value cannot be parsed.
    """
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip()
    if not text:
        return None
    if text.lower().startswith("now"):
        return int(datetime.now(timezone.utc).timestamp() * 1000)
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        pass
    try:
        return int(text)
    except ValueError:
        return None


class BinanceAsyncClient:
    """Async spot client for the public market-data endpoints Tradiny uses."""

    base_url: str
    _client: httpx2.AsyncClient
    _api_key: str | None
    _api_secret: str | None

    def __init__(
        self,
        api_key: str | None = None,
        api_secret: str | None = None,
        base_url: str = SPOT_API_BASE,
    ):
        self.base_url = base_url.rstrip("/")
        self._client = httpx2.AsyncClient(
            base_url=self.base_url,
            headers={"Accept": "application/json"},
            timeout=httpx2.Timeout(30.0),
            http2=True,
        )
        self._api_key = api_key
        self._api_secret = api_secret

    async def __aenter__(self) -> BinanceAsyncClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self._client.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _get(
        self, path: str, params: dict[str, str | int | float] | None = None
    ) -> JSONBody:
        response = await self._client.get(path, params=params)
        response.raise_for_status()
        return response.json()

    async def get_exchange_info(self) -> ExchangeInfo:
        """Return the spot exchangeInfo document (list of trading symbols)."""
        return cast(ExchangeInfo, await self._get("/api/v3/exchangeInfo"))

    async def get_historical_klines(
        self,
        symbol: str,
        interval: str,
        start_str: str | int | float | None = None,
        end_str: str | int | float | None = None,
        limit: int | None = None,
    ) -> list[RawKline]:
        """Fetch klines, paginating like python-binance's get_historical_klines.

        Returns a list of raw kline arrays:
        [open_time, open, high, low, close, volume, close_time, ...].
        """
        # python-binance only truncates the output when the caller explicitly
        # passed a limit; with the default (limit=None) it paginates the whole
        # [start, end] range. Keeping that distinction: truncating here would
        # silently drop the middle of large ranges (the "16:04 -> next-day
        # 15:03" gap bug).
        initial_limit_set = limit is not None
        if limit is None:
            limit = 1000

        timeframe = interval_to_milliseconds(interval)
        if timeframe is None:
            raise ValueError(f"Unknown Binance interval: {interval}")

        start_ts = _parse_datetime(start_str)
        end_ts = _parse_datetime(end_str)

        output: list[RawKline] = []
        pages = 0
        while True:
            params = {
                "symbol": symbol,
                "interval": interval,
                "limit": limit,
            }
            if start_ts is not None:
                params["startTime"] = start_ts
            if end_ts is not None:
                params["endTime"] = end_ts

            batch = cast(list[RawKline], await self._get("/api/v3/klines", params))

            if batch:
                output.extend(batch)

            if initial_limit_set and len(output) > limit:
                output = output[:limit]
                break

            # Fewer than a full page means we've reached the end of the range.
            if not batch or len(batch) < limit:
                break

            start_ts = batch[-1][0] + timeframe

            if end_ts is not None and start_ts >= end_ts:
                break

            # python-binance slept 1s after every 3rd page; keep that courtesy.
            pages += 1
            if pages % 3 == 0:
                await asyncio.sleep(1)

        return output


class BinanceStream(Stream):
    """A single reconnecting kline stream for one (symbol, interval).

    Mirrors the callback contract python-binance's ThreadedWebsocketManager gave
    the provider: the callback receives the parsed kline event dict. Each stream
    owns its own asyncio task, so one dropped stream never affects another.
    """

    def __init__(
        self,
        symbol: str,
        interval: str,
        callback: Callable[[KlineEvent], None],
        api_key: str | None = None,
    ):
        self.symbol = symbol
        self.interval = interval
        self.callback = callback
        self._api_key = api_key
        self._task: asyncio.Task[None] | None = None
        self._stop = asyncio.Event()

    @property
    def stream_name(self) -> str:
        return f"{self.symbol.lower()}@kline_{self.interval}"

    def start(self) -> BinanceStream:
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._run())
        return self

    async def _run(self):
        url = f"{SPOT_STREAM_URL}/stream?streams={self.stream_name}"
        backoff = 1
        while not self._stop.is_set():
            try:
                async with ws_connect(url, open_timeout=10) as ws:
                    backoff = 1
                    async for message in ws:
                        self._handle(message)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logging.error(
                    f"Binance stream {self.stream_name} error: {e}; "
                    f"reconnecting in {backoff}s"
                )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30)

    def _handle(self, message: str | bytes) -> None:
        try:
            data = json.loads(message)
        except (json.JSONDecodeError, TypeError):
            return
        # Combined-stream frames wrap the event under "data".
        event = data.get("data", data)
        if event.get("e") == "kline":
            self.callback(event)

    @override
    async def stop(self) -> None:
        self._stop.set()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            # Bounded wait: an unbounded `await task` here wedged the provider
            # child's dispatch forever when the stream task's cancellation did
            # not settle (observed live: on_close stuck on this await, leaking
            # a semaphore slot per stuck stream until every history request
            # blocked). The cancelled task is left to finish on its own loop.
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout=5)
            except (asyncio.CancelledError, asyncio.TimeoutError, Exception):
                pass
