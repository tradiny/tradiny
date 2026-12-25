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

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import random
import threading
import json
import asyncio
from typing import Any, Callable, cast, override

import httpx2
from websockets.asyncio.client import connect as ws_connect

from app_types import (
    Datapoint,
    DataProviderCatalogRow,
    ProviderMessage,
    RawKline,
)
from config import Config
from provider import Provider

# The exchange's /info endpoint rate-limits at high *instantaneous* rates. We do
# NOT artificially cap our own request rate (pacing) — two concurrent scans
# should simply run side by side. The only request-level protections are the two
# things that are *not* rate-capping: (1) a client timeout so a single hung
# response can never wedge a provider worker forever, and (2) a retry, with a
# little backoff, when we do genuinely get a 429/5xx so a symbol is not silently
# dropped because it happened to race the limit. (The real win for concurrent
# full-book scans is the backend's shared indicator cache deduplicating identical
# work — see app/handlers.py and backend/config.py worker counts.)
HYPERLIQUID_MAX_ATTEMPTS = 4
HYPERLIQUID_RETRYABLE_STATUS = {429, 500, 502, 503, 504, 520, 522, 524}


class HyperliquidStream:
    """A single reconnecting candle stream for one (symbol, interval)."""

    symbol: str
    interval: str
    callback: Callable[[str | bytes], None]
    _task: asyncio.Task[None] | None
    _stop: asyncio.Event

    def __init__(
        self, symbol: str, interval: str, callback: Callable[[str | bytes], None]
    ):
        self.symbol = symbol
        self.interval = interval
        self.callback = callback
        self._task = None
        self._stop = asyncio.Event()

    def start(self) -> HyperliquidStream:
        if self._task is None or self._task.done():
            self._stop.clear()
            self._task = asyncio.create_task(self._run())
        return self

    async def _run(self) -> None:
        ws_url = "wss://api.hyperliquid.xyz/ws"
        hl_interval = HyperliquidProvider.interval_map.get(self.interval, "1h")
        backoff = 1
        while not self._stop.is_set():
            try:
                async with ws_connect(ws_url, open_timeout=10) as ws:
                    backoff = 1
                    subscription = {
                        "method": "subscribe",
                        "subscription": {
                            "type": "candle",
                            "coin": self.symbol,
                            "interval": hl_interval,
                        },
                    }
                    await ws.send(json.dumps(subscription))
                    async for message in ws:
                        self.callback(message)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logging.error(
                    f"Hyperliquid stream {self.symbol} {self.interval} error: {e}; "
                    f"reconnecting in {backoff}s"
                )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30)

    async def stop(self) -> None:
        self._stop.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
            self._task = None


class HyperliquidProvider(Provider):
    key = "Hyperliquid"
    type = "candlestick"

    lock = threading.Lock()
    ws_clients: dict[tuple[str, str], list[int]] = {}  # (symbol, interval) -> client ids
    streams: dict[tuple[str, str], HyperliquidStream] = {}
    streams_started_at: dict[tuple[str, str], datetime] = {}
    streams_stopped_at: dict[tuple[str, str], datetime] = {}
    streams_scheduled: dict[tuple[str, str], bool] = {}
    _client: httpx2.AsyncClient | None = None

    # Hyperliquid API endpoints
    BASE_URL = "https://api.hyperliquid.xyz"
    REST_URL = f"{BASE_URL}"
    WS_URL = "wss://api.hyperliquid.xyz/ws"

    # Interval map
    interval_map: dict[str, str] = {
        "1m": "1m",
        "3m": "3m",
        "5m": "5m",
        "15m": "15m",
        "30m": "30m",
        "1h": "1h",
        "2h": "2h",
        "4h": "4h",
        "8h": "8h",
        "12h": "12h",
        "1d": "1d",
        "3d": "3d",
        "1w": "1w",
        "1M": "1M",
    }

    @override
    def init(self) -> None:
        # Everything runs on the provider process's event loop; no thread pool.
        self._client = httpx2.AsyncClient(
            base_url=self.REST_URL,
            headers={
                "Content-Type": "application/json",
                "User-Agent": "tradiny-bot/1.0",
            },
            # A slow/hung response must never wedge a provider worker forever;
            # get_history's retry re-issues the request on a bounded attempt.
            timeout=httpx2.Timeout(10.0),
            http2=True,
        )

    async def _ensure_client(self) -> httpx2.AsyncClient:
        if self._client is None:
            self.init()
        # ty cannot narrow the class attribute through init()'s side effect.
        return cast(httpx2.AsyncClient, self._client)

    async def get_dataset(self) -> list[DataProviderCatalogRow]:
        """Get all available assets from Hyperliquid."""
        client = await self._ensure_client()

        symbols: list[DataProviderCatalogRow] = []
        try:
            response = await self._fetch_all_assets(client)

            if response is not None and "universe" in response:
                for asset in cast("list[dict[str, object]]", response["universe"]):
                    symbol = cast(str, asset["name"])
                    name_label = f"{symbol}"

                    symbols.append(
                        {
                            "source": HyperliquidProvider.key,
                            "name": symbol,
                            "name_label": name_label,
                            "type": HyperliquidProvider.type,
                            "categories": ["Crypto"],
                            "intervals": [
                                "1m",
                                "3m",
                                "5m",
                                "15m",
                                "30m",
                                "1h",
                                "2h",
                                "4h",
                                "8h",
                                "12h",
                                "1d",
                                "3d",
                                "1w",
                                "1M",
                            ],
                            "outputs": [
                                {"name": "open", "y_axis": "price"},
                                {"name": "high", "y_axis": "price"},
                                {"name": "low", "y_axis": "price"},
                                {"name": "close", "y_axis": "price"},
                                {"name": "volume", "y_axis": "price"},
                            ],
                        }
                    )
        except Exception as e:
            logging.error(f"Error fetching Hyperliquid assets: {e}")

        return symbols

    async def _fetch_all_assets(self, client: httpx2.AsyncClient) -> dict[str, object] | None:
        """Fetch all assets from Hyperliquid API."""
        try:
            response = await client.post("/info", json={"type": "meta"})
            return cast("dict[str, object]", response.json())
        except Exception as e:
            logging.error(f"Error fetching assets: {e}")
            return None

    def schedule_message(self, delay: float, message: ProviderMessage) -> None:
        # Runs on the provider event loop; no dedicated thread.
        asyncio.get_event_loop().call_later(delay, self._deliver_scheduled, message)

    def _deliver_scheduled(self, message: ProviderMessage) -> None:
        self.respond(message)

    @override
    async def start_streaming(self, ws_client: int | None, symbol: str, interval: str) -> None:
        """Start streaming data for a symbol and interval."""

        if (symbol, interval) in HyperliquidProvider.streams_stopped_at:
            # Hyperliquid implementation needs recovery time
            diff = (
                datetime.now(timezone.utc)
                - HyperliquidProvider.streams_stopped_at[(symbol, interval)]
            )
            seconds = 5
            if diff <= timedelta(seconds=seconds):
                if (symbol, interval) not in HyperliquidProvider.streams_scheduled:
                    HyperliquidProvider.streams_scheduled[(symbol, interval)] = True
                    return self.schedule_message(
                        seconds - diff.total_seconds(),
                        {
                            "action": "start_streaming",
                            "args": (ws_client, symbol, interval),
                        },
                    )
                else:
                    return

        if (symbol, interval) in HyperliquidProvider.streams_stopped_at:
            del HyperliquidProvider.streams_stopped_at[(symbol, interval)]
        HyperliquidProvider.streams_scheduled.pop((symbol, interval), None)

        start = False
        with HyperliquidProvider.lock:
            if (symbol, interval) not in HyperliquidProvider.ws_clients:
                HyperliquidProvider.ws_clients[(symbol, interval)] = []
            if ws_client not in HyperliquidProvider.ws_clients[(symbol, interval)]:
                if ws_client is not None:
                    HyperliquidProvider.ws_clients[(symbol, interval)].append(ws_client)
                start = True

        if start:
            await self._start_hyperliquid_stream(symbol, interval)

    def format_datapoint(self, symbol: str, interval: str, k: RawKline) -> Datapoint:
        """Format a single datapoint."""
        # Handle both timestamp formats (seconds and milliseconds)
        timestamp: int | float = cast(int | float, k[0])
        if timestamp < 1000000000000:  # If timestamp is in seconds
            timestamp = timestamp * 1000

        date_str = datetime.fromtimestamp(timestamp / 1000, timezone.utc).strftime(
            "%Y-%m-%d %H:%M:%S"
        )
        d: Datapoint = {
            "date": date_str,
            f"{HyperliquidProvider.key}-{symbol}-{interval}-open": k[1],
            f"{HyperliquidProvider.key}-{symbol}-{interval}-high": k[2],
            f"{HyperliquidProvider.key}-{symbol}-{interval}-low": k[3],
            f"{HyperliquidProvider.key}-{symbol}-{interval}-close": k[4],
            f"{HyperliquidProvider.key}-{symbol}-{interval}-volume": k[5],
        }
        return d

    @override
    async def no_update(self, symbol: str, interval: str) -> None:
        """Handle no update scenario."""
        logging.info(f"No update for {symbol} {interval}, restarting...")

        await self._stop_stream(symbol, interval)
        HyperliquidProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
            timezone.utc
        )

        await self.start_streaming(None, symbol, interval)

    async def _stop_stream(self, symbol: str, interval: str) -> None:
        with HyperliquidProvider.lock:
            stream = HyperliquidProvider.streams.pop((symbol, interval), None)
        if stream is not None:
            await stream.stop()

    async def _start_hyperliquid_stream(self, symbol: str, interval: str) -> None:
        """Start Hyperliquid WebSocket stream."""

        try:
            if (symbol, interval) in HyperliquidProvider.streams:
                return

            def handle_stream(message: str | bytes) -> None:
                try:
                    msg = json.loads(message)

                    # Handle subscription confirmation
                    if msg.get("type") == "subscription":
                        logging.info(f"Subscribed to {symbol} {interval}")
                        return

                    # Handle candle data
                    if (
                        msg.get("channel") == "candle"
                        and msg.get("data", {}).get("s") == symbol
                    ):
                        data = msg.get("data", {})
                        if data and all(
                            key in data for key in ["o", "h", "l", "c", "v"]
                        ):
                            k = [
                                data.get("t", 0),  # timestamp start in ms
                                float(data.get("o", 0)),  # open
                                float(data.get("h", 0)),  # high
                                float(data.get("l", 0)),  # low
                                float(data.get("c", 0)),  # close
                                float(data.get("v", 0)),  # volume
                            ]

                            data_point = self.format_datapoint(symbol, interval, k)

                            self.respond(
                                {
                                    "action": "update_in_cache",
                                    "args": (
                                        HyperliquidProvider.key,
                                        symbol,
                                        interval,
                                        [data_point],
                                    ),
                                }
                            )

                            ws_clients = HyperliquidProvider.ws_clients.get(
                                (symbol, interval), []
                            )

                            if len(ws_clients) > 0:
                                self.respond(
                                    {
                                        "action": "write_message",
                                        "ws_clients": ws_clients,
                                        "source": HyperliquidProvider.key,
                                        "name": symbol,
                                        "interval": interval,
                                        "args": [
                                            json.dumps(
                                                {
                                                    "type": "data_update",
                                                    "source": HyperliquidProvider.key,
                                                    "name": symbol,
                                                    "interval": interval,
                                                    "data": data_point,
                                                }
                                            )
                                        ],
                                    }
                                )
                except json.JSONDecodeError:
                    pass
                except Exception as e:
                    logging.error(f"Error processing WebSocket message: {e}")

            HyperliquidProvider.streams_started_at[(symbol, interval)] = datetime.now(
                timezone.utc
            )

            stream = HyperliquidStream(symbol, interval, handle_stream)
            stream.start()

            with HyperliquidProvider.lock:
                HyperliquidProvider.streams[(symbol, interval)] = stream

        except Exception as e:
            logging.error(f"Failed to start stream {(symbol, interval)}: {e}")
            HyperliquidProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
                timezone.utc
            )

    @override
    async def get_history(
        self,
        symbol: str,
        interval: str,
        start_time_query: str,
        end_time_query: str,
        count: int,
    ) -> list[Datapoint]:
        """Get historical data for a symbol and interval."""
        try:
            client = await self._ensure_client()

            # Convert interval to Hyperliquid format
            hl_interval = HyperliquidProvider.interval_map.get(interval, "1h")

            # Handle "now UTC" string
            start_dt: datetime
            end_dt: datetime
            if start_time_query == "now UTC":
                start_dt = datetime.now(timezone.utc)
            else:
                start_dt = datetime.fromisoformat(
                    start_time_query.replace("Z", "+00:00")
                )

            if end_time_query == "now UTC":
                end_dt = datetime.now(timezone.utc)
            else:
                end_dt = datetime.fromisoformat(end_time_query.replace("Z", "+00:00"))

            # Calculate start and end timestamps in milliseconds
            start_timestamp = int(start_dt.timestamp() * 1000)
            end_timestamp = int(end_dt.timestamp() * 1000)

            # Fetch historical klines using the correct endpoint format. A genuine
            # transient 429/5xx is retried with a little backoff (honouring
            # Retry-After when present) so a symbol is never silently dropped
            # just because it raced the limit. We do not pace ourselves: two
            # concurrent scans run side by side.
            response = None
            for attempt in range(1, HYPERLIQUID_MAX_ATTEMPTS + 1):
                response = await client.post(
                    "/info",
                    json={
                        "type": "candleSnapshot",
                        "req": {
                            "coin": symbol,
                            "interval": hl_interval,
                            "startTime": start_timestamp,
                            "endTime": end_timestamp,
                        },
                    },
                )
                if response.status_code == 200 or (
                    response.status_code not in HYPERLIQUID_RETRYABLE_STATUS
                ):
                    break
                if attempt == HYPERLIQUID_MAX_ATTEMPTS:
                    break
                retry_after = response.headers.get("Retry-After")
                delay = None
                if retry_after is not None:
                    try:
                        delay = float(retry_after)
                    except (TypeError, ValueError):
                        delay = None
                if delay is None:
                    delay = min(8.0, 0.5 * (2 ** (attempt - 1)))
                    delay += random.uniform(0, 0.25)
                logging.warning(
                    f"Hyperliquid {response.status_code} fetching {symbol} {interval} "
                    f"(attempt {attempt}/{HYPERLIQUID_MAX_ATTEMPTS}); "
                    f"retrying in {delay:.2f}s"
                )
                await asyncio.sleep(delay)

            # Check response status. The retry loop above always assigns
            # response on its first iteration; the None check is a runtime
            # guard ty cannot see through the loop.
            if response is None or response.status_code != 200:  # ty: ignore[redundant-condition-strict]
                logging.error(
                    f"Error fetching history: HTTP "
                    f"{response.status_code if response else 'no response'} - "
                    f"{response.text if response else ''}"
                )
                return []

            data = response.json()

            # The response is an array directly, not nested in "candles"
            klines = data if isinstance(data, list) else data.get("candles", [])

            # Convert to the format expected by format_datapoint
            formatted_klines: list[RawKline] = []
            for k in klines:
                if isinstance(k, dict):
                    # Handle object format: {t: timestamp, o: open, h: high, l: low, c: close, v: volume}
                    formatted_k = [
                        k.get("t", 0),  # timestamp start in ms
                        float(k.get("o", 0)),  # open
                        float(k.get("h", 0)),  # high
                        float(k.get("l", 0)),  # low
                        float(k.get("c", 0)),  # close
                        float(k.get("v", 0)),  # volume
                    ]
                elif len(k) >= 6:
                    # Handle array format: [timestamp, open, high, low, close, volume]
                    formatted_k = k[:6]
                else:
                    continue

                formatted_klines.append(formatted_k)

            return [
                self.format_datapoint(symbol, interval, k) for k in formatted_klines
            ]
        except Exception as e:
            logging.error(f"Error fetching history for {symbol} {interval}: {e}")
            return []

    @override
    async def on_close(self, ws_client: int, symbol: str, interval: str) -> None:
        """Handle WebSocket client disconnection."""
        with HyperliquidProvider.lock:
            if (symbol, interval) in HyperliquidProvider.ws_clients:
                if ws_client in HyperliquidProvider.ws_clients[(symbol, interval)]:
                    HyperliquidProvider.ws_clients[(symbol, interval)].remove(ws_client)

        if (symbol, interval) in HyperliquidProvider.streams_started_at:
            # Hyperliquid implementation needs recovery time
            diff = (
                datetime.now(timezone.utc)
                - HyperliquidProvider.streams_started_at[(symbol, interval)]
            )
            seconds = 60 * 5
            if diff <= timedelta(seconds=seconds):
                HyperliquidProvider.streams_started_at[(symbol, interval)] = (
                    datetime.now(timezone.utc)
                )
                schedule_in_seconds = (seconds - diff.total_seconds()) + 5
                return self.schedule_message(
                    schedule_in_seconds,
                    {"action": "on_close", "args": (ws_client, symbol, interval)},
                )

        with HyperliquidProvider.lock:
            if (symbol, interval) in HyperliquidProvider.streams_started_at:
                del HyperliquidProvider.streams_started_at[(symbol, interval)]

            if (symbol, interval) in HyperliquidProvider.ws_clients:
                logging.info(
                    f"{symbol} {interval} running {len(HyperliquidProvider.ws_clients[(symbol, interval)])} clients..."
                )

                if (
                    len(HyperliquidProvider.ws_clients[(symbol, interval)]) == 0
                ):  # No more clients interested
                    del HyperliquidProvider.ws_clients[(symbol, interval)]

                    if (symbol, interval) in HyperliquidProvider.streams:
                        logging.info(f"{symbol} {interval} stopping streaming...")
                        await self._stop_stream(symbol, interval)

                        HyperliquidProvider.streams_stopped_at[(symbol, interval)] = (
                            datetime.now(timezone.utc)
                        )
