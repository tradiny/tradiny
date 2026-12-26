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
import threading
import json
import asyncio
import time
from typing import Any, TypedDict, override

import httpx2

from config import Config
from provider import Provider
from app_types import Datapoint, DataProviderCatalogRow, ProviderMessage, RawKline
from data_providers.binance_client import BinanceAsyncClient, BinanceStream


# One asset row of Binance's public get-all-asset response: {"assetCode": str,
# "assetName": str, ...}. Only these two keys are read; the rest is untrusted
# venue JSON, so the value type is open.
AssetMetadata = dict[str, object]


class KlineEvent(TypedDict):
    """One kline frame of Binance's websocket stream, as delivered to the
    provider's handle_stream callback. The "k" object is the kline payload:
    open time (ms), open/high/low/close (str), volume (str), plus trade-count
    and bookkeeping fields the provider does not read."""

    e: str  # event type, "kline" for kline frames
    k: KlinePayload


class KlinePayload(TypedDict):
    t: str  # open time (ms)
    o: str  # open price
    h: str  # high price
    l: str  # low price
    c: str  # close price
    v: str  # volume


async def fetch_binance_asset_data() -> dict[str, AssetMetadata]:
    """Fetch spot asset metadata from Binance's public asset endpoint.

    Uses httpx2 over HTTP/2. Returns a mapping of assetCode -> asset metadata.
    """
    url = "https://www.binance.com/bapi/asset/v2/public/asset/asset/get-all-asset"
    asset_metadata: dict[str, AssetMetadata] = {}
    headers = {"accept": "*/*", "user-agent": "curl/8.5.0"}

    try:
        async with httpx2.AsyncClient(http2=True, timeout=30.0) as client:
            response = await client.get(url, headers=headers)
            response.raise_for_status()
            data = response.json()
            for d in data.get("data", []):
                asset_metadata[d["assetCode"]] = d
    except Exception as e:
        logging.error(f"An error occurred: {e}")

    return asset_metadata


class BinanceProvider(Provider):
    key = "Binance"
    type = "candlestick"

    # Shared across the (single) provider process. Guarded by `lock`.
    lock = threading.Lock()
    ws_clients: dict[tuple[str, str], list[int]] = {}
    streams: dict[tuple[str, str], BinanceStream] = {}
    streams_started_at: dict[tuple[str, str], datetime] = {}
    streams_stopped_at: dict[tuple[str, str], datetime] = {}
    streams_scheduled: dict[tuple[str, str], bool] = {}

    _client: BinanceAsyncClient | None
    _asset_metadata: dict[str, AssetMetadata]

    @override
    def init(self) -> None:
        # Everything below runs on the provider process's event loop; there is no
        # separate thread pool. The async client is created lazily on first use.
        self._client = BinanceAsyncClient(
            Config.BINANCE_API_KEY, Config.BINANCE_API_SECRET
        )
        self._asset_metadata = {}

    async def _ensure_client(self) -> BinanceAsyncClient:
        if self._client is None:
            self._client = BinanceAsyncClient(
                Config.BINANCE_API_KEY, Config.BINANCE_API_SECRET
            )
        return self._client

    async def get_dataset(self) -> list[DataProviderCatalogRow]:
        client = await self._ensure_client()
        asset_metadata = await self._get_asset_metadata()

        exchange_info = await client.get_exchange_info()
        symbols: list[DataProviderCatalogRow] = []
        for s in exchange_info["symbols"]:
            if s["status"] == "TRADING":
                symbol = s["symbol"]

                base_asset = s["baseAsset"]
                quote_asset = s["quoteAsset"]
                if (
                    base_asset
                    and base_asset in asset_metadata
                    and quote_asset
                    and quote_asset in asset_metadata
                ):
                    name_label = f"{asset_metadata[base_asset]['assetName']} - {asset_metadata[quote_asset]['assetName']}"
                else:
                    name_label = s["symbol"]

                symbols.append(
                    {
                        "source": BinanceProvider.key,
                        "name": s["symbol"],
                        "name_label": name_label,
                        "type": BinanceProvider.type,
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
                            "6h",
                            "8h",
                            "12h",
                            "1d",
                            "1w",
                            "1M",
                        ],
                        "outputs": [
                            {"name": "open", "y_axis": "price"},
                            {"name": "high", "y_axis": "price"},
                            {"name": "low", "y_axis": "price"},
                            {"name": "close", "y_axis": "price"},
                            {"name": "volume", "y_axis": "volume"},
                        ],
                    }
                )
        return symbols

    async def _get_asset_metadata(self) -> dict[str, AssetMetadata]:
        if not self._asset_metadata:
            self._asset_metadata = await fetch_binance_asset_data()
        return self._asset_metadata

    def schedule_message(self, delay: float, message: ProviderMessage) -> None:
        # Runs on the provider event loop; no dedicated thread.
        asyncio.get_event_loop().call_later(delay, self._deliver_scheduled, message)

    def _deliver_scheduled(self, message: ProviderMessage) -> None:
        self.respond(message)

    @override
    async def start_streaming(self, ws_client: int, symbol: str, interval: str) -> None:

        if (symbol, interval) in BinanceProvider.streams_stopped_at:
            # Binance implementation needs at least 5 seconds to recover from the
            # stopped state.
            diff = (
                datetime.now(timezone.utc)
                - BinanceProvider.streams_stopped_at[(symbol, interval)]
            )
            seconds = 5
            if diff <= timedelta(seconds=seconds):

                if (symbol, interval) not in BinanceProvider.streams_scheduled:
                    BinanceProvider.streams_scheduled[(symbol, interval)] = True
                    BinanceProvider.streams_stopped_at[(symbol, interval)] = (
                        datetime.now(timezone.utc)
                    )
                    return self.schedule_message(
                        seconds - diff.total_seconds(),
                        {
                            "action": "start_streaming",
                            "args": (ws_client, symbol, interval),
                        },
                    )
                else:
                    return

        if (symbol, interval) in BinanceProvider.streams_stopped_at:
            del BinanceProvider.streams_stopped_at[(symbol, interval)]
        BinanceProvider.streams_scheduled.pop((symbol, interval), None)

        with BinanceProvider.lock:
            if (symbol, interval) not in BinanceProvider.ws_clients:
                BinanceProvider.ws_clients[(symbol, interval)] = []

            newly_added = ws_client not in BinanceProvider.ws_clients[
                (symbol, interval)
            ]
            if newly_added:
                BinanceProvider.ws_clients[(symbol, interval)].append(ws_client)

        # _start_binance_stream acquires the same non-reentrant lock, so it must
        # run OUTSIDE the `with` block above; holding it here deadlocked the
        # provider child's event loop on the second acquire.
        if newly_added:
            await self._start_binance_stream(symbol, interval)

    def format_datapoint(self, symbol: str, interval: str, k: RawKline) -> Datapoint:
        date_str = datetime.fromtimestamp(k[0] / 1000, timezone.utc).strftime(
            "%Y-%m-%d %H:%M:%S"
        )
        return {
            "date": date_str,
            f"{BinanceProvider.key}-{symbol}-{interval}-open": k[1],
            f"{BinanceProvider.key}-{symbol}-{interval}-high": k[2],
            f"{BinanceProvider.key}-{symbol}-{interval}-low": k[3],
            f"{BinanceProvider.key}-{symbol}-{interval}-close": k[4],
            f"{BinanceProvider.key}-{symbol}-{interval}-volume": k[5],
        }

    @override
    async def no_update(self, symbol: str, interval: str) -> None:
        logging.info(f"No update for {symbol} {interval}, restarting...")

        await self._stop_stream(symbol, interval)
        BinanceProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
            timezone.utc
        )

        await self.start_streaming(0, symbol, interval)

    async def _stop_stream(self, symbol: str, interval: str) -> None:
        with BinanceProvider.lock:
            stream = BinanceProvider.streams.pop((symbol, interval), None)
        if stream is not None:
            await stream.stop()

    async def _start_binance_stream(self, symbol: str, interval: str) -> None:
        try:
            if (symbol, interval) in BinanceProvider.streams:
                return

            logging.info(f"starting streaming for {symbol}, {interval}")
            BinanceProvider.streams_started_at[(symbol, interval)] = datetime.now(
                timezone.utc
            )

            def handle_stream(event: KlineEvent) -> None:
                data = self.format_datapoint(
                    symbol,
                    interval,
                    [
                        event["k"]["t"],
                        event["k"]["o"],
                        event["k"]["h"],
                        event["k"]["l"],
                        event["k"]["c"],
                        event["k"]["v"],
                    ],
                )

                self.respond(
                    {
                        "action": "update_in_cache",
                        "args": (BinanceProvider.key, symbol, interval, [data]),
                    }
                )

                ws_clients = BinanceProvider.ws_clients.get((symbol, interval), [])

                if len(ws_clients) > 0:
                    self.respond(
                        {
                            "action": "write_message",
                            "ws_clients": ws_clients,
                            "source": BinanceProvider.key,
                            "name": symbol,
                            "interval": interval,
                            "args": [
                                json.dumps(
                                    {
                                        "type": "data_update",
                                        "source": BinanceProvider.key,
                                        "name": symbol,
                                        "interval": interval,
                                        "data": data,
                                    }
                                )
                            ],
                        }
                    )

            stream = BinanceStream(symbol, interval, handle_stream)
            stream.start()

            with BinanceProvider.lock:
                BinanceProvider.streams[(symbol, interval)] = stream

        except Exception as e:
            logging.error(f"Failed to start stream {(symbol, interval)}: {e}")

    @override
    async def get_history(
        self,
        symbol: str,
        interval: str,
        start_time_query: str,
        end_time_query: str,
        count: int,
    ) -> list[Datapoint]:
        client = await self._ensure_client()
        new_klines = await client.get_historical_klines(
            symbol, interval, start_time_query, end_time_query
        )
        return [self.format_datapoint(symbol, interval, k) for k in new_klines]

    @override
    async def on_close(self, ws_client: int, symbol: str, interval: str) -> None:

        with BinanceProvider.lock:
            if (symbol, interval) in BinanceProvider.ws_clients:
                if ws_client in BinanceProvider.ws_clients[(symbol, interval)]:
                    BinanceProvider.ws_clients[(symbol, interval)].remove(ws_client)

        if (symbol, interval) in BinanceProvider.streams_started_at:
            # Binance implemention needs at least 5 seconds to recover from the
            # stopped state.
            diff = (
                datetime.now(timezone.utc)
                - BinanceProvider.streams_started_at[(symbol, interval)]
            )
            seconds = 60 * 5
            if diff <= timedelta(seconds=seconds):
                BinanceProvider.streams_started_at[(symbol, interval)] = datetime.now(
                    timezone.utc
                )
                schedule_in_seconds = (seconds - diff.total_seconds()) + 5
                return self.schedule_message(
                    schedule_in_seconds,
                    {"action": "on_close", "args": (ws_client, symbol, interval)},
                )

        with BinanceProvider.lock:
            if (symbol, interval) in BinanceProvider.streams_started_at:
                del BinanceProvider.streams_started_at[(symbol, interval)]

            if (symbol, interval) in BinanceProvider.ws_clients:
                logging.info(
                    f"{symbol} {interval} running {len(BinanceProvider.ws_clients[(symbol, interval)])} clients..."
                )

                if (
                    len(BinanceProvider.ws_clients[(symbol, interval)]) == 0
                ):  # No more clients interested
                    del BinanceProvider.ws_clients[(symbol, interval)]

                    if (symbol, interval) in BinanceProvider.streams:
                        logging.info(f"{symbol} {interval} stopping streaming...")
                        BinanceProvider.streams_stopped_at[(symbol, interval)] = (
                            datetime.now(timezone.utc)
                        )
                        await self._stop_stream(symbol, interval)
