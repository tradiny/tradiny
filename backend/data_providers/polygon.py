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

import threading
import re
from datetime import datetime, timedelta, timezone
import logging
from collections.abc import Iterator
from typing import Any, cast, override

from polygon import RESTClient
from polygon import WebSocketClient
from polygon.rest.models import Agg, Ticker
from polygon.websocket.models import EquityAgg, WebSocketMessage

from app_types import BarRecord, Datapoint, ProviderMessage
from provider import Provider
from config import Config


class PolygonProvider(Provider):
    interval_map: dict[str, dict[str, object]] = {
        "1m": {"timespan": "minute", "multiplier": 1},
        "3m": {"timespan": "minute", "multiplier": 3},
        "5m": {"timespan": "minute", "multiplier": 5},
        "15m": {"timespan": "minute", "multiplier": 15},
        "30m": {"timespan": "minute", "multiplier": 30},
        "1h": {"timespan": "hour", "multiplier": 1},
        "2h": {"timespan": "hour", "multiplier": 2},
        "4h": {"timespan": "hour", "multiplier": 4},
        "6h": {"timespan": "hour", "multiplier": 6},
        "8h": {"timespan": "hour", "multiplier": 8},
        "12h": {"timespan": "hour", "multiplier": 12},
        "1d": {"timespan": "day", "multiplier": 1},
        "3d": {"timespan": "day", "multiplier": 3},
        "1w": {"timespan": "week", "multiplier": 1},
        "1M": {"timespan": "month", "multiplier": 1},
    }
    intervals_date_formats: dict[str, str] = {
        "1m": "%Y-%m-%d %H:%M:00",
        "3m": "%Y-%m-%d %H:%M:00",
        "5m": "%Y-%m-%d %H:%M:00",
        "15m": "%Y-%m-%d %H:%M:00",
        "30m": "%Y-%m-%d %H:%M:00",
        "1h": "%Y-%m-%d %H:00:00",
        "2h": "%Y-%m-%d %H:00:00",
        "3h": "%Y-%m-%d %H:00:00",
        "4h": "%Y-%m-%d %H:00:00",
        "6h": "%Y-%m-%d %H:00:00",
        "8h": "%Y-%m-%d %H:00:00",
        "12h": "%Y-%m-%d %H:00:00",
        "1d": "%Y-%m-%d 00:00:00",
        "3d": "%Y-%m-%d 00:00:00",
        "1w": "%Y-%m-%d 00:00:00",
        "1M": "%Y-%m-01 00:00:00",
    }
    key = "polygon_io"
    type = "candlestick"
    # Dead attrs kept from the pre-thread-local era; the actual REST client is
    # cached per-thread in _get_rest_client(). Typed to document they hold no
    # real client object.
    client: str = "not initialized"
    twm: str = "not initialized"
    lock = threading.Lock()
    ws_clients: dict[tuple[str, str], list[int]] = {}  # (symbol, interval) -> clients
    streams: dict[tuple[str, str], str] = {}  # (symbol, interval) -> stream channel
    streams_started_at: dict[tuple[str, str], datetime] = {}
    streams_stopped_at: dict[tuple[str, str], datetime] = {}
    streams_scheduled: dict[tuple[str, str], bool] = {}
    symbol_intervals_map: dict[str, list[str]] = {}
    cache: dict[tuple[str, str], BarRecord] = {}
    wsclient: WebSocketClient
    _thread_local = threading.local()

    @override
    def init(self) -> None:
        PolygonProvider.wsclient = WebSocketClient(
            api_key=Config.POLYGON_IO_API_KEY, feed="delayed.polygon.io"
        )

        # approach taken from the Polygon examples
        # https://github.com/polygon-io/client-python/blob/master/examples/websocket/stocks-ws_extra.py
        def run_wsclient() -> None:
            PolygonProvider.wsclient.run(self.handle_msg)

        wsclient_thread = threading.Thread(target=run_wsclient)
        wsclient_thread.start()

    def _get_rest_client(self) -> RESTClient:
        client: RESTClient | None = cast(
            "RESTClient | None", getattr(PolygonProvider._thread_local, "client", None)
        )
        if client is None:
            client = RESTClient(api_key=Config.POLYGON_IO_API_KEY)
            PolygonProvider._thread_local.client = client
        return client

    def get_dataset(self) -> list[dict[str, Any]]:  # no-any: catalog rows are the provider-defined JSON shape stored verbatim in the data_entities table
        tickers: list[dict[str, Any]] = []  # no-any: catalog rows are the provider-defined JSON shape stored verbatim in the data_entities table
        client = self._get_rest_client()

        def to_ticker(t: Ticker) -> dict[str, Any]:  # no-any: catalog rows are the provider-defined JSON shape stored verbatim in the data_entities table
            return {
                "source": PolygonProvider.key,
                "source_label": t.primary_exchange,
                "name": t.ticker,
                "name_label": t.name,
                "type": PolygonProvider.type,
                "categories": [(t.market or "").capitalize()],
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
                    "3d",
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

        limit = 1000
        data = Config.POLYGON_MARKETS.split(",")

        logging.info("Started fetching tickers from Polygon.")

        markets: dict[str, dict[str, Any]] = {  # no-any: heterogeneous filter params unpacked as **kwargs into an untyped REST client
            "options": {
                "params": {"market": "options"},
                "message": "Fetching options.",
            },
            "indices": {
                "params": {"market": "indices"},
                "message": "Fetching indices.",
            },
            "fx": {"params": {"market": "fx"}, "message": "Fetching fx."},
            "crypto": {"params": {"market": "crypto"}, "message": "Fetching crypto."},
            "stocks": {
                "params": {"market": "stocks", "type": "CS", "active": True},
                "message": "Fetching stocks (this might take a while).",
            },
        }

        for key, value in markets.items():
            if key in data:
                logging.info(f'{value["message"]}')
                # list_tickers kwargs are heterogeneous JSON filter fields;
                # the call-site cast pins them to the library's signature.
                for t in client.list_tickers(
                    limit=limit,
                    **cast(dict[str, Any], value["params"]),  # no-any: heterogeneous filter params unpacked as **kwargs into an untyped REST client
                ):
                    # list_tickers is annotated Iterator[Ticker] | HTTPResponse;
                    # iterating yields Ticker (the HTTPResponse branch is only
                    # reached with raw=True, which we do not use).
                    tickers.append(to_ticker(cast(Ticker, t)))

        logging.info("Done fetching tickers from Polygon.")
        return tickers

    def format_datapoint(self, ticker: str, interval: str, k: BarRecord) -> Datapoint:
        d: Datapoint = {
            "date": k["date"],
            f"{PolygonProvider.key}-{ticker}-{interval}-open": k["open"],
            f"{PolygonProvider.key}-{ticker}-{interval}-high": k["high"],
            f"{PolygonProvider.key}-{ticker}-{interval}-low": k["low"],
            f"{PolygonProvider.key}-{ticker}-{interval}-close": k["close"],
            f"{PolygonProvider.key}-{ticker}-{interval}-volume": k["volume"],
        }
        return d

    def interval_date(self, interval: str, date_str: str) -> str:

        date = datetime.strptime(date_str, "%Y-%m-%d %H:%M:%S").replace(
            tzinfo=timezone.utc
        )

        if interval in ["3m", "5m", "15m", "30m"]:
            n = int(re.findall(r"\d+", interval)[0])
            m = date.minute - (date.minute % n)
            date = date.replace(minute=m)
        if interval in ["2h", "4h", "6h", "8h", "12h"]:
            n = int(re.findall(r"\d+", interval)[0])
            h = date.hour - (date.hour % n)
            date = date.replace(hour=h)
        if interval in ["3d"]:
            n = int(re.findall(r"\d+", interval)[0])
            d = date.day - (date.day % n)
            if d == 0:
                d = 1
            date = date.replace(day=d)

        date_str = date.strftime(PolygonProvider.intervals_date_formats[interval])

        return date_str

    @override
    async def get_history(
        self,
        ticker: str,
        interval: str,
        start_time_query: str,
        end_time_query: str,
        count: int,
    ) -> list[Datapoint]:
        f = datetime.strptime(
            self.interval_date(interval, start_time_query), "%Y-%m-%d %H:%M:%S"
        ).replace(tzinfo=timezone.utc)

        if end_time_query == "now UTC":
            t = datetime.now(timezone.utc)
        else:
            t = datetime.strptime(end_time_query, "%Y-%m-%d %H:%M:%S").replace(
                tzinfo=timezone.utc
            )

        def to_dict(a: Agg) -> BarRecord:
            date = datetime.fromtimestamp(
                cast(int, a.timestamp) / 1000, timezone.utc
            ).strftime("%Y-%m-%d %H:%M:%S")
            return {
                "date": date,
                "open": cast(float, a.open),
                "high": cast(float, a.high),
                "low": cast(float, a.low),
                "close": cast(float, a.close),
                "volume": cast(float, a.volume),
            }

        client = self._get_rest_client()

        # list_aggs is annotated Iterator[Agg] | HTTPResponse; iterating yields
        # Agg (the HTTPResponse branch is only reached with raw=True).
        aggs = client.list_aggs(
            ticker,
            cast(int, PolygonProvider.interval_map[interval]["multiplier"]),
            cast(str, PolygonProvider.interval_map[interval]["timespan"]),
            int(f.timestamp() * 1000),
            int(t.timestamp() * 1000),
            adjusted=True,
            sort="asc",
            limit=50000,
        )
        return [
            self.format_datapoint(ticker, interval, to_dict(a))
            for a in cast(Iterator[Agg], aggs)
        ]

    def update_symbol_intervals_map(self) -> None:

        for k in PolygonProvider.ws_clients.keys():
            s, i = k

            if s not in PolygonProvider.symbol_intervals_map:
                PolygonProvider.symbol_intervals_map[s] = []

            if i not in PolygonProvider.symbol_intervals_map[s]:
                PolygonProvider.symbol_intervals_map[s].append(i)

    @override
    async def start_streaming(self, ws_client: int | None, symbol: str, interval: str) -> None:

        try:

            with PolygonProvider.lock:
                if (symbol, interval) not in PolygonProvider.ws_clients:
                    PolygonProvider.ws_clients[(symbol, interval)] = []

                if ws_client not in PolygonProvider.ws_clients[(symbol, interval)]:

                    if ws_client is not None:
                        PolygonProvider.ws_clients[(symbol, interval)].append(ws_client)

                    self.update_symbol_intervals_map()

                    if (symbol, interval) not in PolygonProvider.streams:
                        logging.info(f"starting streaming for {symbol}, {interval}")
                        PolygonProvider.streams_started_at[(symbol, interval)] = (
                            datetime.now(timezone.utc)
                        )

                        PolygonProvider.streams[(symbol, interval)] = f"A.{symbol}"
                        PolygonProvider.wsclient.subscribe(f"A.{symbol}")

        except Exception as e:
            logging.error(f"Failed to start stream {(symbol, interval)}: {e}")

    def handle_msg(self, msgs: list[WebSocketMessage]) -> None:
        for m in msgs:
            # The provider subscribes to the "A" channel (see start_streaming),
            # so the client hands us EquityAggs; the library's parse() also
            # yields trades/quotes/etc. that lack these fields, and those are
            # skipped rather than crashing the stream thread.
            if not isinstance(m, EquityAgg):
                continue
            # EquityAgg's own annotations are Optional[...] but they are always
            # populated for agg events; a missing field is a protocol violation.
            if (
                m.symbol is None
                or m.open is None
                or m.close is None
                or m.high is None
                or m.low is None
                or m.volume is None
                or m.start_timestamp is None
            ):
                continue
            symbol: str = m.symbol
            open_price: float = m.open
            close: float = m.close
            high: float = m.high
            low: float = m.low
            volume: float = m.volume
            date = datetime.fromtimestamp(m.start_timestamp / 1000, timezone.utc)

            if symbol in PolygonProvider.symbol_intervals_map:
                intervals = PolygonProvider.symbol_intervals_map[symbol]
                for interval in intervals:

                    ws_clients = PolygonProvider.ws_clients.get((symbol, interval), [])
                    if len(ws_clients) > 0:
                        _date = self.interval_date(
                            interval, date.strftime("%Y-%m-%d %H:%M:%S")
                        )

                        if (symbol, interval) not in PolygonProvider.cache:
                            PolygonProvider.cache[(symbol, interval)] = {}

                        cached = PolygonProvider.cache[(symbol, interval)]
                        if (
                            "date" in cached
                            and _date == cached["date"]
                        ):
                            if high > cast(float, cached["high"]):
                                cached["high"] = high
                            if low < cast(float, cached["low"]):
                                cached["low"] = low
                            cached["close"] = close
                            cached["volume"] = cast(float, cached["volume"]) + volume
                        else:
                            PolygonProvider.cache[(symbol, interval)] = {
                                "date": _date,
                                "open": open_price,
                                "high": high,
                                "low": low,
                                "close": close,
                                "volume": volume,
                            }

                        self.respond(
                            {
                                "action": "data_update_merge",
                                "ws_clients": ws_clients,
                                "source": PolygonProvider.key,
                                "name": symbol,
                                "interval": interval,
                                "data": self.format_datapoint(
                                    symbol,
                                    interval,
                                    PolygonProvider.cache[(symbol, interval)],
                                ),
                            }
                        )

    @override
    async def on_close(self, ws_client: int, symbol: str, interval: str) -> None:

        with PolygonProvider.lock:
            if (symbol, interval) in PolygonProvider.ws_clients:
                if ws_client in PolygonProvider.ws_clients[(symbol, interval)]:
                    PolygonProvider.ws_clients[(symbol, interval)].remove(ws_client)

        with PolygonProvider.lock:
            if (symbol, interval) in PolygonProvider.streams_started_at:
                del PolygonProvider.streams_started_at[(symbol, interval)]

            if (symbol, interval) in PolygonProvider.ws_clients:
                logging.info(
                    f"{symbol} {interval} running {len(PolygonProvider.ws_clients[(symbol, interval)])} clients..."
                )

                if (
                    len(PolygonProvider.ws_clients[(symbol, interval)]) == 0
                ):  # No more clients interested
                    del PolygonProvider.ws_clients[(symbol, interval)]

                    if (symbol, interval) in PolygonProvider.streams:
                        logging.info(f"{symbol} {interval} stopping streaming...")
                        stream = PolygonProvider.streams[(symbol, interval)]
                        del PolygonProvider.streams[(symbol, interval)]

                        PolygonProvider.wsclient.unsubscribe(stream)

    @override
    async def no_update(self, symbol: str, interval: str) -> None:
        logging.info(f"No update for {symbol} {interval}, restarting...")

        if (symbol, interval) in PolygonProvider.streams:
            stream = PolygonProvider.streams[(symbol, interval)]
            del PolygonProvider.streams[(symbol, interval)]

            PolygonProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
                timezone.utc
            )
            PolygonProvider.wsclient.unsubscribe(stream)

        await self.start_streaming(None, symbol, interval)
