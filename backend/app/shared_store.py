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

"""Process-shared caches.

``historical_data_cache``
    The candle store, written by the main process (provider responses arrive
    there via ``merge_data``) and read by the indicator process pool. This
    crossing is the reason it must be a ``multiprocessing.Manager`` proxy: a
    plain per-process dict is copy-on-write under fork, so a pool worker keeps
    the snapshot it inherited at fork time and never sees later writes from the
    parent. That silently starves every indicator ("do not have data" / no_data)
    whenever a worker is forked before the candles are cached. The Manager proxy
    costs an IPC round-trip per access, which is the price of correctness here.

``indicator_result_cache()``
    A bounded, lock-protected LRU living inside each worker process. This one is
    deliberately *not* shared: it caches computed indicator results, is written
    and read within the same process, and sharing it would add Manager traffic
    for no benefit. Per-process is what lets repeated scan work be deduped with
    a local dict lookup instead of an IPC round-trip.
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Generic, TypeVar

from app_types import CachedData

_KT = TypeVar("_KT")
_VT = TypeVar("_VT")


class BoundedLRUCache(Generic[_KT, _VT]):
    """Thread-safe LRU with optional TTL. Local to one process by design."""

    def __init__(self, maxsize: int = 2000, ttl: float | None = None):
        self._entries: OrderedDict[_KT, tuple[float | None, _VT]] = OrderedDict()
        self._maxsize = max(int(maxsize or 0), 0)
        self._ttl = ttl
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    def get(self, key: _KT) -> _VT | None:
        if self._maxsize <= 0:
            return None
        now = time.time()
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                self.misses += 1
                return None
            expires, value = entry
            if self._ttl is not None and expires is not None and expires < now:
                del self._entries[key]
                self.misses += 1
                return None
            self._entries.move_to_end(key)
            self.hits += 1
            return value

    def put(self, key: _KT, value: _VT) -> None:
        if self._maxsize <= 0:
            return
        expires = None if self._ttl is None else time.time() + self._ttl
        with self._lock:
            self._entries[key] = (expires, value)
            self._entries.move_to_end(key)
            while len(self._entries) > self._maxsize:
                self._entries.popitem(last=False)

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    def stats(self) -> dict[str, int]:
        with self._lock:
            return {"size": len(self._entries), "hits": self.hits, "misses": self.misses}


_indicator_cache: BoundedLRUCache[str, CachedData] | None = None
_indicator_cache_lock = threading.Lock()


def _build_indicator_result_cache() -> BoundedLRUCache[str, CachedData]:
    from config import Config

    return BoundedLRUCache(
        maxsize=int(Config.INDICATOR_CACHE_SIZE),
        ttl=float(Config.INDICATOR_CACHE_TTL_SECONDS),
    )


def indicator_result_cache() -> BoundedLRUCache[str, CachedData]:
    """The calling process's own indicator result cache.

    Every worker process gets its own LRU. Caching is per-process rather than
    shared precisely so that a hit costs a dict lookup instead of an IPC
    round-trip; the trade-off is that N workers may each compute the same
    indicator once, which is still far cheaper than the manager path.
    """
    global _indicator_cache
    # ty cannot narrow a module-level global through a `global` reassignment,
    # so it flags the inner check as redundant; it is the real guard against two
    # threads building the cache concurrently.
    if _indicator_cache is None:
        with _indicator_cache_lock:
            if _indicator_cache is None:  # ty: ignore[redundant-condition-strict]
                _indicator_cache = _build_indicator_result_cache()
    return _indicator_cache


def reset_indicator_result_cache() -> None:
    """Give this process a fresh indicator cache.

    Called from the worker initializer: under fork a child inherits the
    parent's cache object by reference, so without a reset every worker would
    share the parent's single LRU and serialize on its lock.
    """
    global _indicator_cache
    with _indicator_cache_lock:
        _indicator_cache = _build_indicator_result_cache()
