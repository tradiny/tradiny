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

import threading

import db
from config import Config
from multiprocessing import Manager

from .fetcher import BlockingFetcher

dbconn = db.create_connection(Config.DB)

# The historical candle cache must be visible across processes: the main process
# writes it (provider responses -> merge_data) and the indicator process pool
# reads it. A plain per-process dict is copy-on-write under fork, so pool workers
# would keep a stale snapshot and every indicator would return no_data. The
# Manager proxy is the cross-process-correct choice; see app/shared_store.py.
_manager = Manager()
historical_data_cache = _manager.dict()

last_update = {}
last_date = {}

providers = {}
clients = {}

lock = threading.Lock()

startup_actions = []
periodic_tasks = []

indicator_fetcher = BlockingFetcher(
    int(Config.INDICATOR_WORKERS),
    shared_cache=historical_data_cache,
)
