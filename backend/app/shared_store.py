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

"""Process-shared caches that keep DataFrame work out of the IPC path.

The previous implementation stored both caches in a ``multiprocessing.Manager``
proxy. A Manager proxy serializes every value on every access, so a single
``historical_data_cache[key]["cached_df"].iterrows()`` inside an indicator
worker crossed the manager pipe once per lookup and pickled the whole frame
both ways. With INDICATOR_WORKERS=16 that was the dominant cost of a scan.

This replaces the manager with two plain per-process dicts:

``historical_data_cache``
    Populated in the main process (provider responses arrive there) and read by
    the WS handlers and the scanner. Under the fork start method the indicator
    pool inherits the same dict object, so a worker read is a plain memory
    access. It is exposed through ``HistoricalCache`` rather than as a bare
    module-level dict so that every consumer shares one object even if the
    module attribute is rebound.

``indicator_result_cache()``
    A bounded, lock-protected LRU living inside each worker process. This is
    where repeated work actually gets deduped: a full-book scan evaluates the
    same indicator on thousands of candidates, and each worker answers those
    from local memory instead of a manager round-trip.

Note on worker visibility: the pools are created with fork (see
``server.py``), so child processes share the parent's memory. If the start
method is ever changed to spawn, the historical cache must be re-attached in
each worker via ``BlockingFetcher``'s initializer.
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Any


class HistoricalCache:
    """Mutable mapping wrapper so all importers share one backing dict.

    ``app.globals.historical_data_cache`` is a module-level name that other
    modules import by value. Rebinding it would silently split the cache in
    two, so consumers go through this object instead.
    """

    __slots__ = ("_data",)

    def __init__(self, data: dict | None = None):
        object.__setattr__(self, "_data", data if data is not None else {})

    def __getitem__(self, key):
        return self._data[key]

    def __setitem__(self, key, value):
        self._data[key] = value

    def __delitem__(self, key):
        del self._data[key]

    def __contains__(self, key):
        return key in self._data

    def __len__(self):
        return len(self._data)

    def __iter__(self):
        return iter(self._data)

    def keys(self):
        return self._data.keys()

    def get(self, key, default=None):
        return self._data.get(key, default)

    def pop(self, key, *args):
        return self._data.pop(key, *args)

    def popitem(self):
        return self._data.popitem()

    def clear(self):
        self._data.clear()


class BoundedLRUCache:
    """Thread-safe LRU with optional TTL. Local to one process by design."""

    def __init__(self, maxsize: int = 2000, ttl: float | None = None):
        self._entries: "OrderedDict[Any, tuple[float | None, Any]]" = OrderedDict()
        self._maxsize = max(int(maxsize or 0), 0)
        self._ttl = ttl
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    def get(self, key: Any) -> Any:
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

    def put(self, key: Any, value: Any) -> None:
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

    def stats(self) -> dict:
        with self._lock:
            return {"size": len(self._entries), "hits": self.hits, "misses": self.misses}


_indicator_cache: BoundedLRUCache | None = None
_indicator_cache_lock = threading.Lock()


def _build_indicator_result_cache() -> BoundedLRUCache:
    from config import Config

    return BoundedLRUCache(
        maxsize=int(Config.INDICATOR_CACHE_SIZE),
        ttl=float(Config.INDICATOR_CACHE_TTL_SECONDS),
    )


def indicator_result_cache() -> BoundedLRUCache:
    """The calling process's own indicator result cache.

    Every worker process gets its own LRU. Caching is per-process rather than
    shared precisely so that a hit costs a dict lookup instead of an IPC
    round-trip; the trade-off is that N workers may each compute the same
    indicator once, which is still far cheaper than the manager path.
    """
    global _indicator_cache
    if _indicator_cache is None:
        with _indicator_cache_lock:
            if _indicator_cache is None:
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
