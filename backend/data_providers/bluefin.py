from datetime import datetime, timedelta, timezone
import logging
import threading
import json
import time
import httpx
import websocket

from config import Config
from provider import Provider


class BluefinProvider(Provider):
    key = "Bluefin"
    type = "candlestick"
    client = None
    lock = threading.Lock()
    ws_clients = {}  # Maps (symbol, interval) to list of clients
    streams = {}  # Maps (symbol, interval) to stream
    streams_started_at = {}
    streams_stopped_at = {}
    streams_scheduled = {}

    # Bluefin API endpoints
    # Environment can be "sui-staging" or "sui-prod" (or whatever Bluefin uses for their environments)
    ENV = getattr(Config, "BLUEFIN_ENV", "sui-staging")
    BASE_URL = f"https://api.{ENV}.bluefin.io"
    REST_URL = f"{BASE_URL}/v1/exchange"
    WS_URL = f"wss://stream.api.{ENV}.bluefin.io/ws/market"

    # Interval map - Bluefin supports standard intervals
    interval_map = {
        "1m": "1m",
        "3m": "3m",
        "5m": "5m",
        "15m": "15m",
        "30m": "30m",
        "1h": "1h",
        "2h": "2h",
        "4h": "4h",
        "6h": "6h",
        "8h": "8h",
        "12h": "12h",
        "1d": "1d",
        "1w": "1w",
    }

    # Valid intervals supported by Bluefin API
    VALID_INTERVALS = {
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
    }

    def init(self):
        """Initialize the Bluefin client."""
        BluefinProvider.client = httpx.Client(
            base_url=self.REST_URL,
            headers={
                "Content-Type": "application/json",
                "User-Agent": "tradiny-bot/1.0",
            },
        )

    def get_dataset(self):
        """Get all available assets from Bluefin."""
        self.init()

        symbols = []
        try:
            # Get all markets using the exchange info endpoint
            response = self._fetch_all_markets()

            if response and "markets" in response:
                for market in response["markets"]:
                    symbol = market.get("symbol")

                    if not symbol:
                        continue

                    # Create name label from base and quote assets
                    base_asset = market.get("baseAsset", {})
                    quote_asset = market.get("quoteAsset", {})

                    base_name = (
                        base_asset.get("symbol", symbol)
                        if isinstance(base_asset, dict)
                        else symbol
                    )
                    quote_name = (
                        quote_asset.get("symbol", symbol)
                        if isinstance(quote_asset, dict)
                        else symbol
                    )
                    name_label = f"{base_name} / {quote_name}"

                    # Get available intervals for this market
                    available_intervals = self._get_available_intervals(market)

                    symbols.append(
                        {
                            "source": BluefinProvider.key,
                            "name": symbol,
                            "name_label": name_label,
                            "type": BluefinProvider.type,
                            "categories": ["Crypto"],
                            "intervals": available_intervals,
                            "outputs": [
                                {"name": "open", "y_axis": "price"},
                                {"name": "high", "y_axis": "price"},
                                {"name": "low", "y_axis": "price"},
                                {"name": "close", "y_axis": "price"},
                                {"name": "volume", "y_axis": "volume"},
                            ],
                        }
                    )
        except Exception as e:
            logging.error(f"Error fetching Bluefin markets: {e}")

        return symbols

    def _fetch_all_markets(self):
        """Fetch all markets from Bluefin API."""
        try:
            response = BluefinProvider.client.get("/info")
            return response.json()
        except Exception as e:
            logging.error(f"Error fetching markets: {e}")
            return None

    def _get_available_intervals(self, market):
        """Get available intervals for a specific market."""
        # Bluefin typically supports standard intervals
        # Return the intervals that are commonly supported
        return list(BluefinProvider.VALID_INTERVALS)

    def schedule_message(self, delay, message):
        """Schedule a message to be sent after a delay."""

        def delayed_execution():
            time.sleep(delay)
            self.respond(message)

        thread = threading.Thread(target=delayed_execution)
        thread.start()

    def start_streaming(self, ws_client, symbol, interval):
        """Start streaming data for a symbol and interval."""

        if (symbol, interval) in BluefinProvider.streams_stopped_at:
            # Bluefin implementation needs recovery time
            diff = (
                datetime.now(timezone.utc)
                - BluefinProvider.streams_stopped_at[(symbol, interval)]
            )
            seconds = 5
            if diff <= timedelta(seconds=seconds):
                if (symbol, interval) not in BluefinProvider.streams_scheduled:
                    BluefinProvider.streams_scheduled[(symbol, interval)] = True
                    return self.schedule_message(
                        seconds - diff.total_seconds(),
                        {
                            "action": "start_streaming",
                            "args": (ws_client, symbol, interval),
                        },
                    )
                else:
                    return

        if (symbol, interval) in BluefinProvider.streams_stopped_at:
            del BluefinProvider.streams_stopped_at[(symbol, interval)]

        start = False
        with BluefinProvider.lock:
            if (symbol, interval) not in BluefinProvider.ws_clients:
                BluefinProvider.ws_clients[(symbol, interval)] = []
            if ws_client not in BluefinProvider.ws_clients[(symbol, interval)]:
                if ws_client is not None:
                    BluefinProvider.ws_clients[(symbol, interval)].append(ws_client)
                start = True

        if start:
            self._start_bluefin_stream(symbol, interval)

    def format_datapoint(self, symbol, interval, k):
        """Format a single datapoint."""
        # Bluefin timestamps are already in milliseconds
        timestamp = k[0]
        try:
            # Ensure timestamp is an integer
            timestamp = int(timestamp)
        except (ValueError, TypeError):
            timestamp = 0

        # Bluefin timestamps are already in milliseconds, no conversion needed
        # If somehow we get a timestamp in seconds, it would be < 1 billion
        # But Bluefin API always returns milliseconds, so we don't need this check
        # if timestamp < 1000000000:
        #     timestamp = timestamp * 1000

        date_str = datetime.fromtimestamp(timestamp / 1000, timezone.utc).strftime(
            "%Y-%m-%d %H:%M:%S"
        )
        return {
            "date": date_str,
            f"{BluefinProvider.key}-{symbol}-{interval}-open": k[1],
            f"{BluefinProvider.key}-{symbol}-{interval}-high": k[2],
            f"{BluefinProvider.key}-{symbol}-{interval}-low": k[3],
            f"{BluefinProvider.key}-{symbol}-{interval}-close": k[4],
            f"{BluefinProvider.key}-{symbol}-{interval}-volume": k[5],
        }

    def no_update(self, symbol, interval):
        """Handle no update scenario."""
        logging.info(f"No update for {symbol} {interval}, restarting...")
        if (symbol, interval) in BluefinProvider.streams:
            stream = BluefinProvider.streams[(symbol, interval)]
            del BluefinProvider.streams[(symbol, interval)]

            BluefinProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
                timezone.utc
            )

        self.start_streaming(None, symbol, interval)

    def _start_bluefin_stream(self, symbol, interval):
        """Start Bluefin WebSocket stream."""

        try:
            # Convert interval to Bluefin format
            bf_interval = BluefinProvider.interval_map.get(interval, "1h")

            # Use websocket-client library
            def on_message(ws, message):
                try:
                    msg = json.loads(message)

                    # Handle subscription confirmation
                    if (
                        msg.get("method") == "Subscribe"
                        and msg.get("status") == "success"
                    ):
                        logging.info(f"Subscribed to {symbol} {interval}")
                        return

                    # Debug: Log all messages for inspection
                    logging.debug(f"WebSocket message: {msg}")

                    # Handle ticker updates
                    if msg.get("stream") == "Ticker" and msg.get("data"):
                        ticker_data = msg.get("data", {})
                        # Ticker format might vary, handle if needed
                        return

                    # Handle candlestick updates
                    if msg.get("stream", "").startswith("Candlestick_"):
                        candle_data = msg.get("data", {})
                        if candle_data and all(
                            key in candle_data for key in ["t", "o", "h", "l", "c", "v"]
                        ):
                            # Bluefin candlestick format: timestamp in ms, prices in nanos (10^-9)
                            # Convert prices from nanos to actual values by dividing by 10^9
                            k = [
                                candle_data.get("t", 0),  # timestamp already in ms
                                float(candle_data.get("o", 0))
                                / 1_000_000_000,  # open: nanos -> actual
                                float(candle_data.get("h", 0))
                                / 1_000_000_000,  # high: nanos -> actual
                                float(candle_data.get("l", 0))
                                / 1_000_000_000,  # low: nanos -> actual
                                float(candle_data.get("c", 0))
                                / 1_000_000_000,  # close: nanos -> actual
                                float(candle_data.get("v", 0))
                                / 1_000_000_000,  # volume: nanos -> actual
                            ]

                            # Debug logging to verify data
                            logging.debug(f"WebSocket candle data: {candle_data}")
                            logging.debug(f"Formatted candle: {k}")

                            data_point = self.format_datapoint(symbol, interval, k)

                            self.respond(
                                {
                                    "action": "update_in_cache",
                                    "args": (
                                        BluefinProvider.key,
                                        symbol,
                                        interval,
                                        [data_point],
                                    ),
                                }
                            )

                            ws_clients = BluefinProvider.ws_clients.get(
                                (symbol, interval), []
                            )

                            if len(ws_clients) > 0:
                                self.respond(
                                    {
                                        "action": "write_message",
                                        "ws_clients": ws_clients,
                                        "source": BluefinProvider.key,
                                        "name": symbol,
                                        "interval": interval,
                                        "args": [
                                            json.dumps(
                                                {
                                                    "type": "data_update",
                                                    "source": BluefinProvider.key,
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

            def on_error(ws, error):
                logging.error(f"WebSocket error: {error}")

            def on_close(ws, close_status_code, close_msg):
                logging.info(f"WebSocket closed for {symbol} {interval}")
                BluefinProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
                    timezone.utc
                )
                # Try to restart after a delay
                self.schedule_message(
                    5,
                    {
                        "action": "start_streaming",
                        "args": (None, symbol, interval),
                    },
                )

            def on_open(ws):
                logging.info(f"WebSocket connected for {symbol} {interval}")
                BluefinProvider.streams_started_at[(symbol, interval)] = datetime.now(
                    timezone.utc
                )

                # Subscribe to ticker and candlestick streams
                subscription = {
                    "method": "Subscribe",
                    "dataStreams": [
                        {
                            "symbol": symbol,
                            "streams": ["Ticker", f"Candlestick_{bf_interval}_Last"],
                        }
                    ],
                }
                ws.send(json.dumps(subscription))

            # Store the WebSocket connection
            ws_url = BluefinProvider.WS_URL
            ws = websocket.WebSocketApp(
                ws_url,
                on_open=on_open,
                on_message=on_message,
                on_error=on_error,
                on_close=on_close,
            )
            # Store the stream
            with BluefinProvider.lock:
                BluefinProvider.streams[(symbol, interval)] = ws

            def run_ws():
                try:
                    ws.run_forever(ping_interval=30, ping_timeout=10)
                except Exception as e:
                    logging.error(
                        f"WebSocket thread crashed for {symbol} {interval}: {e}"
                    )

            thread = threading.Thread(target=run_ws)
            thread.daemon = True
            thread.start()

        except Exception as e:
            logging.error(f"Failed to start stream {(symbol, interval)}: {e}")
            BluefinProvider.streams_stopped_at[(symbol, interval)] = datetime.now(
                timezone.utc
            )

    def get_history(self, symbol, interval, start_time_query, end_time_query, count):
        """Get historical data for a symbol and interval."""
        try:
            # Convert interval to Bluefin format
            bf_interval = BluefinProvider.interval_map.get(interval, "1h")

            # Handle "now UTC" string
            if start_time_query == "now UTC":
                start_time_query = datetime.now(timezone.utc)
            elif isinstance(start_time_query, str):
                start_time_query = datetime.fromisoformat(
                    start_time_query.replace("Z", "+00:00")
                )

            if end_time_query == "now UTC":
                end_time_query = datetime.now(timezone.utc)
            elif isinstance(end_time_query, str):
                end_time_query = datetime.fromisoformat(
                    end_time_query.replace("Z", "+00:00")
                )

            # Calculate start and end timestamps in milliseconds
            start_timestamp = int(start_time_query.timestamp() * 1000)
            end_timestamp = int(end_time_query.timestamp() * 1000)

            # Fetch historical klines using the candlesticks endpoint
            params = {
                "symbol": symbol,
                "interval": bf_interval,
                "type": "last",  # Bluefin uses "last" for last price type
                "limit": min(count, 1000),  # Bluefin API limit
                "start_time_at_millis": start_timestamp,
                "end_time_at_millis": end_timestamp,
            }

            # Build query string
            query_string = "&".join(
                f"{k}={v}" for k, v in params.items() if v is not None
            )

            response = BluefinProvider.client.get(f"/candlesticks?{query_string}")

            # Check response status
            if response.status_code != 200:
                logging.error(
                    f"Error fetching history: HTTP {response.status_code} - {response.text}"
                )
                return []

            data = response.json()

            # Bluefin candlesticks response format - handle both array and object formats
            klines = []
            if isinstance(data, list):
                klines = data
                logging.debug(
                    f"Candlesticks response (list): {data[:3]}"
                )  # Log first 3 items
            elif isinstance(data, dict) and "candlesticks" in data:
                klines = data["candlesticks"]
                logging.debug(
                    f"Candlesticks response (dict with candlesticks): {data['candlesticks'][:3]}"
                )  # Log first 3 items
            elif isinstance(data, dict) and "data" in data:
                klines = data["data"]
                logging.debug(
                    f"Candlesticks response (dict with data): {data['data'][:3]}"
                )  # Log first 3 items
            else:
                logging.debug(
                    f"Unexpected candlesticks response format: {type(data)} - {data}"
                )

            # Convert to the format expected by format_datapoint
            formatted_klines = []
            for k in klines:
                # Bluefin candlestick format: [timestamp, open, high, low, close, volume, closeTime, quoteVolume, trades]
                # All prices are in nanos (10^-9), timestamps in milliseconds
                # All values are returned as strings, need to convert to float
                if isinstance(k, dict):
                    try:
                        timestamp = int(k.get("t", 0))
                    except (ValueError, TypeError):
                        timestamp = 0
                    formatted_k = [
                        timestamp,  # timestamp already in ms
                        float(k.get("o", "0")) / 1_000_000_000,  # open: nanos -> actual
                        float(k.get("h", "0")) / 1_000_000_000,  # high: nanos -> actual
                        float(k.get("l", "0")) / 1_000_000_000,  # low: nanos -> actual
                        float(k.get("c", "0"))
                        / 1_000_000_000,  # close: nanos -> actual
                        float(k.get("v", "0"))
                        / 1_000_000_000,  # volume: nanos -> actual
                    ]
                elif isinstance(k, list) and len(k) >= 6:
                    try:
                        timestamp = int(k[0])
                    except (ValueError, TypeError):
                        timestamp = 0
                    formatted_k = [
                        timestamp,  # timestamp already in ms
                        float(k[1]) / 1_000_000_000,  # open: nanos -> actual
                        float(k[2]) / 1_000_000_000,  # high: nanos -> actual
                        float(k[3]) / 1_000_000_000,  # low: nanos -> actual
                        float(k[4]) / 1_000_000_000,  # close: nanos -> actual
                        float(k[5]) / 1_000_000_000,  # volume: nanos -> actual
                    ]
                else:
                    continue

                formatted_klines.append(formatted_k)
            return [
                self.format_datapoint(symbol, interval, k) for k in formatted_klines
            ]
        except Exception as e:
            logging.error(f"Error fetching history for {symbol} {interval}: {e}")
            return []

    def on_close(self, ws_client, symbol, interval):
        """Handle WebSocket client disconnection."""
        with BluefinProvider.lock:
            if (symbol, interval) in BluefinProvider.ws_clients:
                if ws_client in BluefinProvider.ws_clients[(symbol, interval)]:
                    BluefinProvider.ws_clients[(symbol, interval)].remove(ws_client)

        if (symbol, interval) in BluefinProvider.streams_started_at:
            # Bluefin implementation needs recovery time
            diff = (
                datetime.now(timezone.utc)
                - BluefinProvider.streams_started_at[(symbol, interval)]
            )
            seconds = 60 * 5
            if diff <= timedelta(seconds=seconds):
                BluefinProvider.streams_started_at[(symbol, interval)] = datetime.now(
                    timezone.utc
                )
                schedule_in_seconds = (seconds - diff.total_seconds()) + 5
                return self.schedule_message(
                    schedule_in_seconds,
                    {"action": "on_close", "args": (ws_client, symbol, interval)},
                )

        with BluefinProvider.lock:
            if (symbol, interval) in BluefinProvider.streams_started_at:
                del BluefinProvider.streams_started_at[(symbol, interval)]

            if (symbol, interval) in BluefinProvider.ws_clients:
                logging.info(
                    f"{symbol} {interval} running {len(BluefinProvider.ws_clients[(symbol, interval)])} clients..."
                )

                if (
                    len(BluefinProvider.ws_clients[(symbol, interval)]) == 0
                ):  # No more clients interested
                    del BluefinProvider.ws_clients[(symbol, interval)]

                    if (symbol, interval) in BluefinProvider.streams:
                        logging.info(f"{symbol} {interval} stopping streaming...")
                        stream = BluefinProvider.streams[(symbol, interval)]
                        try:
                            stream.close()
                        except Exception as e:
                            logging.warning(
                                f"Failed to close WebSocket for {symbol} {interval}: {e}"
                            )

                        del BluefinProvider.streams[(symbol, interval)]

                        BluefinProvider.streams_stopped_at[(symbol, interval)] = (
                            datetime.now(timezone.utc)
                        )
