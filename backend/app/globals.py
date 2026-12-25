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
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import cast

import db
from config import Config
from multiprocessing import Manager

from app_types import ClientRegistry, HistoricalDataCache, ProviderRegistry

from .fetcher import BlockingFetcher

dbconn = db.create_connection(Config.DB)

# The historical candle cache must be visible across processes: the main process
# writes it (provider responses -> merge_data) and the indicator process pool
# reads it. A plain per-process dict is copy-on-write under fork, so pool workers
# would keep a stale snapshot and every indicator would return no_data. The
# Manager proxy is the cross-process-correct choice; see app/shared_store.py.
_manager = Manager()
# typeshed declares the Manager proxy's methods as dynamically generated
# (*args, **kwargs) -> Any, so a DictProxy never satisfies a plain dict type.
# The cast is the single honest boundary: everything downstream sees the real
# dict[str, Any] shape, and the proxy is never re-typed elsewhere.
historical_data_cache: HistoricalDataCache = cast(
    HistoricalDataCache, _manager.dict()
)

# Per-source bookkeeping for the last provider response (timestamp / newest
# candle date). Written from the provider response handler, read by the periodic
# task. Both are keyed by (source, name, interval).
last_update: dict[tuple[str, str, str], datetime] = {}
last_date: dict[tuple[str, str, str], str] = {}

providers: ProviderRegistry = {}
clients: ClientRegistry = {}

lock = threading.Lock()

# A zero-argument startup action run once during app lifespan startup.
StartupAction = Callable[[], Awaitable[None]]

startup_actions: list[StartupAction] = []
periodic_tasks: list[StartupAction] = []

indicator_fetcher = BlockingFetcher(
    int(Config.INDICATOR_WORKERS),
    shared_cache=historical_data_cache,
)
