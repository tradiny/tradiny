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

"""Shared type definitions for the message protocols crossing process/thread
boundaries in this backend.

The values these describe originate from untrusted websocket clients and from
third-party exchange APIs, so nothing here is validated at runtime; the types
document the shapes the code actually expects. TypedDicts use ``total=False``
because different ``action``/``type`` discriminators carry different field sets.
"""

from __future__ import annotations

import queue as _queue_module
import threading as _threading_module
from datetime import datetime

import pandas as pd
from typing import TYPE_CHECKING, Any, NotRequired, Protocol, TypedDict

if TYPE_CHECKING:
    from provider import MonitoringThread


class DataMapEntry(TypedDict):
    """One entry of an indicator request's ``dataMap``: binds an indicator
    output field to a subscribed data series. The frontend produces exactly
    this shape (types/config.ts: IndicatorDataMapEntry)."""

    source: str
    name: str
    interval: str
    value: str


# The dataMap of an indicator/optimize request: output field name -> binding.
DataMap = dict[str, DataMapEntry]

# An indicator input value. The indicator's declared ``space`` (a list of
# candidate values) fixes the concrete type per input; validate_inputs coerces
# client-supplied values onto it before calc() ever sees them.
IndicatorInput = str | float | int

# One input descriptor of an indicator class: {"name", "space", "default"}.
# ``space`` is the list of candidate values the indicator accepts; ``default``
# is its fallback. Both are indicator-defined, hence object.
IndicatorInputDescriptor = dict[str, object]

# A whole indicator definition as the client sends it: {"id": "<path>",
# "inputs": {...}, ...}. The catalog entry carries more fields (klass,
# categories, ...) but the request only needs id/inputs.
IndicatorDef = dict[str, Any]  # no-any: untrusted client JSON with a discriminator-driven shape; the catalog variant is IndicatorCatalogEntry

# The in-memory indicator catalog entry built by indicators.get_indicator_data:
# path + the indicator class + display metadata.
IndicatorCatalogEntry = dict[str, Any]  # no-any: heterogeneous catalog entry mixing a class object, strings and lists
IndicatorCatalog = dict[str, IndicatorCatalogEntry]

# A Web Push subscription object as the browser's PushManager reports it:
# {"endpoint": str, "keys": {"p256dh": str, "auth": str}}. The member names
# are fixed by the Web Push protocol, so the shape is fully known.
PushSubscriptionKeys = dict[str, str]


class PushSubscription(TypedDict, total=False):
    """A Web Push subscription object as the browser's PushManager reports it."""

    endpoint: str
    keys: PushSubscriptionKeys

# The client-supplied data-provider config embedded in scan settings:
# {"full_url": str, "data": [...], ...}. "data" holds per-candidate request
# fragments; their element shape is provider-defined JSON.
DataProviderConfig = dict[str, Any]  # no-any: untrusted client JSON; "data" is a provider-defined request list

# One rule of an alert/scan rule set. ``type1``/``type2`` discriminate
# "indicator" | "data" | "value" and determine which other keys are present.
Rule = dict[str, Any]  # no-any: discriminator-driven rule shape from untrusted client JSON

# The oscillator GA strategy settings the client sends with an
# "optimize_indicator_params" request (max_drawdown_atr_length, output,
# overbought, oversold, max_drawdown_atr). Client-defined strategy params are
# read by key, so the shape is open-ended.
StrategySettings = dict[str, Any]  # no-any: client-defined strategy parameters read by key; shape is strategy-specific

# One scan candidate row as the client sends it inside settings.
ScanSettings = dict[str, Any]  # no-any: untrusted client JSON; carries search/rules/operators/indicators/dataProviderConfig

# A task queued for the scanner worker. ``action`` discriminates: "scan"
# carries settings + client bookkeeping, "scan_stop" carries client_id,
# "done" carries nothing.
ScannerTask = dict[str, Any]  # no-any: action-discriminated task whose payload is the client-supplied ScanSettings

class AlertTask(TypedDict, total=False):
    """Tasks the alert worker consumes. The set of present keys depends on
    ``action``: "new_alert" carries ``settings``, "alert" carries ``alert_id``,
    "update" carries ``message`` + ``alert``, "done" carries nothing."""

    action: str
    settings: AlertSettings
    alert_id: int
    message: str
    alert: AlertRow

# One catalog row the providers build in get_dataset() and the app stores in
# the data_entities table. All providers emit the same key set; the values are
# provider-defined JSON, so open-ended fields use object.
DataProviderCatalogRow = dict[str, object]

# The data-provider metadata the app stores per (source, name) and forwards to
# send_historical_data: the catalog entry fields (source, name, type, ...) the
# frontend uses to render the series. Shape is provider-defined JSON.
DataProviderMetadata = dict[str, Any]  # no-any: provider-defined JSON catalog entry stored verbatim

# Queue + thread tuple types for the alert and scanner workers. The queue is
# bounded (WorkerThread enforces the cap) and the thread list holds the worker
# threads for shutdown coordination.
AlertQueue = tuple[_queue_module.Queue[AlertTask], list[_threading_module.Thread]]
ScannerQueue = tuple[_queue_module.Queue[ScannerTask], list[_threading_module.Thread]]


class CachedData(TypedDict):
    """The historical-candle cache record, one entry of HistoricalDataCache:
    the cached DataFrame plus the timestamp of the last fetch."""

    cached_df: pd.DataFrame
    last_fetched_time: datetime


class Subscriptions(TypedDict):
    """The per-connection subscription map. The two lists have different
    element shapes: "data" holds (source, name, interval) cache keys,
    "indicators" holds the indicator request messages the client sent."""

    data: list[tuple[str, str, str]]
    indicators: list[ClientMessage]


class ClientConnection(TypedDict):
    """One entry of the ``clients`` registry, keyed by ``id(websocket)``.

    ``websocket`` is deliberately typed as ``Any`` rather than ``WebSocket``:
    the registry is read from the app process, the indicator-worker process and
    the scanner, and the object put there is a ``fastapi.WebSocket`` whose own
    ``send_text`` is not awaitable in every state.
    """

    websocket: Any  # no-any: registry is read from multiple processes; the stored object is a fastapi.WebSocket whose send_text is not awaitable in every state
    subscriptions: Subscriptions


# The provider registry maps a source name ("binance", "hyperliquid", ...) to
# the MonitoringThread supervising that provider process. It lives in app/globals
# and is read by the app, the router, the periodic task and the connection
# manager, so its shape is defined once here.
ProviderRegistry = dict[str, "MonitoringThread"]

# The live websocket registry maps id(websocket) -> connection bookkeeping.
ClientRegistry = dict[int, ClientConnection]

# The historical-candle cache, keyed by (source, name, interval). It must be
# cross-process visible, so app/globals builds it with multiprocessing.Manager;
# the resulting proxy is assignable to this plain-dict shape. Each value is a
# CachedData record (cached_df + last_fetched_time).
HistoricalDataCache = dict[tuple[str, str, str], CachedData]


# A single OHLCV datapoint as it travels provider -> app -> client. The keys
# are dynamic: "date" plus f"{source}-{symbol}-{interval}-{open|high|low|close|volume}".
Datapoint = dict[str, str | float]

# A raw exchange kline row: [open_time_ms, open, high, low, close, volume, ...].
# Exchange APIs return heterogeneous JSON arrays; element types vary per venue.
RawKline = list[Any]  # no-any: exchange JSON arrays are heterogeneous per venue (str timestamps, float prices, int volumes)

# An OHLCV candle row keyed by field name (date/open/high/low/close/volume).
# Providers receive this shape from their websocket handlers and their REST
# history fetchers; value types are heterogeneous across venues (date str,
# prices float, volume int|float).
BarRecord = dict[str, str | float]


class ProviderMessage(TypedDict, total=False):
    """Messages put on the mp queues between the app process and provider
    processes (request_queue) and back (response_queue)."""

    action: str
    args: tuple[Any, ...] | list[Any]  # no-any: heterogeneous per-action call arguments forwarded to provider methods
    ws_client: int
    ws_clients: list[int]
    source: str
    name: str
    interval: str
    metadata: DataProviderMetadata
    message_type: str
    count: int
    end: str
    range: list[str]
    new_klines: list[Datapoint]
    future_key: str
    # Payload of a provider "data_update_merge" push (polygon uses this shape):
    # a single merged candle. The app merges it into the historical cache
    # before forwarding to clients.
    data: Datapoint


class WorkerTask(TypedDict, total=False):
    """Tasks queued for the alert/scanner worker threads."""

    action: str
    settings: AlertSettings
    alert_id: int
    client_id: int
    client_ip: str


class AlertSettings(TypedDict, total=False):
    """The alert configuration blob the client sends with an "alert" request
    and the backend stores in the alerts table. Field presence depends on the
    alert type (rule-based vs expiry); ``total=False`` documents that."""

    message: str
    subscription: PushSubscription
    dataProviderConfig: DataProviderConfig
    rules: list[Rule]
    operators: list[str]
    indicators: IndicatorCatalog


class ClientMessage(TypedDict, total=False):
    """Messages received from browser clients on /websocket/. Field presence
    depends on the ``type`` discriminator."""

    type: str
    source: str
    name: str
    interval: str
    count: int
    end: str
    stream: bool
    search: str
    id: str
    indicator: IndicatorDef
    inputs: dict[str, IndicatorInput]
    dataMap: DataMap
    range: list[str]
    strategy: str
    strategySettings: dict[str, IndicatorInput]
    history: int
    dataProviderConfig: DataProviderConfig
    conversation_id: str
    description: str
    prompt: str
    img: str


class DataRequestMessage(TypedDict):
    """``type: "data"`` — request the last ``count`` candles of one source."""

    type: str
    source: str
    name: str
    interval: str
    count: int
    stream: bool


class HistoryRequestMessage(TypedDict):
    """``type: "data_history"`` — request candles ending at ``end``."""

    type: str
    source: str
    name: str
    interval: str
    count: int
    end: str


class IndicatorRequestMessage(TypedDict):
    """``type: "indicator"`` / ``"indicator_history"``."""

    type: str
    id: str
    indicator: IndicatorDef
    inputs: dict[str, IndicatorInput]
    dataMap: DataMap
    range: list[str]
    count: int
    stream: bool


class OptimizeRequestMessage(TypedDict):
    """``type: "optimize_indicator_params"``."""

    type: str
    strategy: str
    strategySettings: dict[str, IndicatorInput]
    indicator: IndicatorDef
    dataMap: DataMap
    history: int
    dataProviderConfig: DataProviderConfig


class AlertRequestMessage(TypedDict):
    """``type: "alert"``."""

    type: str


class ScanRequestMessage(TypedDict):
    """``type: "scan"``."""

    type: str


class PromptRequestMessage(TypedDict):
    """``type: "prompt"`` / ``"prompt_reply"``."""

    type: str
    conversation_id: str
    description: str
    prompt: str
    img: str


class AlertRow(TypedDict):
    """One row of the ``alerts`` table, as returned by db.get_alerts /
    db.get_alert_by_id. ``created_at`` and the ``*_sent_at`` columns are
    NULL until the corresponding notification fires."""

    id: int
    settings: AlertSettings
    created_at: NotRequired[datetime | None]
    next_tick: NotRequired[int | None]
    notified_at: NotRequired[datetime | None]
    expiry_notification_sent_at: NotRequired[datetime | None]
    expire_date: NotRequired[datetime | None]
    added_notification_sent_at: NotRequired[datetime | None]


class NewAlert(TypedDict):
    """The partial alert row returned by db.add_alert immediately after the
    INSERT, before the remaining columns are populated by later notifications."""

    id: int | None
    settings: AlertSettings
    expire_date: datetime


class DataEntityRow(TypedDict):
    """One row of the ``data_entities`` table, as returned by
    db.search_data_entities. ``details`` is the JSON-serialized catalog entry
    (source, name, intervals, ...) and its shape is provider-defined."""

    id: str
    name: str
    details: str  # JSON-serialized; use json.loads() to parse
    type: str


class Stream(Protocol):
    """Anything a provider exposes in its ``streams`` mapping: it must be
    stoppable."""

    async def stop(self) -> None: ...


class Closable(Protocol):
    """Anything the alert worker needs to tear down: a websocket connection
    (websockets' ClientConnection) exposing an async close()."""

    async def close(self) -> None: ...


class AlertDataMessage(TypedDict):
    """A data frame the app pushes to a subscribed websocket, as the alert
    worker receives it: ``type`` is "data_init"/"indicator_init" (``data`` is
    the list of candles sent at subscribe time) or "data_update"/
    "indicator_update" (``data`` is a single new candle)."""

    type: str
    data: Datapoint | list[Datapoint]


class AlertEvaluationData(TypedDict, total=False):
    """Per-alert state the alert worker keeps between websocket frames.

    ``websocket_client`` is the raw ``websockets`` client connection the alert
    subscribed with (not a fastapi WebSocket); it is typed as object because the
    worker only calls ``.close()`` on it. ``lastDataPoint`` accumulates the most
    recent OHLCV values the rules are evaluated against.
    """

    websocket_client: Closable
    lastDataPoint: dict[str, object]
