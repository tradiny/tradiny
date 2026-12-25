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

import json
import logging
import threading
import time
from collections import Counter
from collections.abc import Callable
from functools import wraps
from hashlib import sha256
from typing import Any, ClassVar, Generic, ParamSpec, TypeVar, cast

from app_types import CachedData

P = ParamSpec("P")
R = TypeVar("R")


def _serialize_params(*args: object, **kwargs: object) -> str:
    """
    Convert (args, kwargs) into a deterministic, hashable string.
    Falls back to str(obj) when json can't handle the object.
    """

    def to_jsonable(o: object) -> object:
        try:
            json.dumps(o)
            return o
        except TypeError:
            return str(o)

    args_ser = [to_jsonable(a) for a in args]
    kwargs_ser = {k: to_jsonable(v) for k, v in sorted(kwargs.items())}

    payload = json.dumps({"args": args_ser, "kwargs": kwargs_ser}, sort_keys=True)
    return sha256(payload.encode()).hexdigest()


class _Suppressor:
    """Collapse a repeated message into one line plus a periodic summary.

    A failing indicator input (e.g. a stored scan config carrying drift=0)
    used to emit one ERROR + one WARNING line per call, which at one failure
    per second buried everything else in the log. Counters are per message
    shape, so a genuinely new problem still shows up on its own line.
    """

    def __init__(self, min_interval: float = 60.0):
        self._lock = threading.Lock()
        self._counts: Counter[str] = Counter()
        self._last_summary: dict[str, float] = {}
        self._min_interval = min_interval

    def record(self, key: str, now: float | None = None) -> None:
        now = time.time() if now is None else now
        with self._lock:
            self._counts[key] += 1
            last = self._last_summary.get(key, 0.0)
            if now - last >= self._min_interval:
                total = self._counts[key]
                self._last_summary[key] = now
                logging.info(
                    "Suppressing repeated '%s' (seen %dx in the last %.0fs)",
                    key,
                    total,
                    self._min_interval,
                )
                self._counts[key] = 0


_suppressor = _Suppressor()


def suppress_repeated(message_key: str) -> None:
    """Log ``message_key`` at most once per suppressor interval."""
    _suppressor.record(message_key)


def cached(
    maxsize: int = 1024,
    ttl: int | None = 600,
    validator: Callable[[Any, tuple[Any, ...], dict[str, Any]], bool] | None = None,  # no-any: validator inspects the cached result and the wrapped call's args; the cached value type is the wrapped function's return, which ParamSpec cannot express at the factory level
    shared_dict: dict[str, Any] | None = None,  # no-any: a multiprocessing Manager proxy; typeshed declares its members as *args/**kwargs -> Any, so no concrete dict type is expressible
) -> Callable[[Callable[P, R]], Callable[P, R]]:
    """
    Decorator factory (multi-process aware):

    maxsize     – max #entries
    ttl         – seconds until automatic expiry (None ⇒ infinite)
    validator   – fn(result, args, kwargs) -> bool
    shared_dict – Manager().dict() (or any dict-like) that should be
                  *visible to all processes*. If omitted we fall back to
                  the original per-process cachetools cache.
    """

    # Ensure a sentinel exists for both code paths
    _MISS = object()

    # ty does not bind P/R to the concrete decorated function inside the
    # factory, so the backend closures are typed against the cached value
    # shape (CachedData for the only decorated function, send_indicator_data)
    # and the wrapper narrows at the boundary.
    if shared_dict is None:
        # Per-process path. Each worker keeps its own LRU, so a hit is a local
        # dict lookup rather than an IPC round-trip to a manager process.
        from app.shared_store import indicator_result_cache

        def _get(k: str) -> CachedData | None:
            return indicator_result_cache().get(k)

        def _put(k: str, v: CachedData) -> None:
            indicator_result_cache().put(k, v)

    else:  # SHARED PATH

        def _get(k: str) -> CachedData | object:
            try:
                exp, val = shared_dict[k]
            except KeyError:
                return _MISS
            if exp is not None and exp < time.time():  # expired
                shared_dict.pop(k, None)
                return _MISS
            return val

        def _put(k: str, v: CachedData) -> None:
            exp = None if ttl is None else time.time() + ttl
            shared_dict[k] = (exp, v)
            # naive size cap (no strict LRU) — avoid iterating the proxy
            if maxsize and len(shared_dict) > maxsize:
                try:
                    # Prefer server-side removal
                    shared_dict.popitem()
                except Exception:
                    # Fallback: pop first available key without using __iter__
                    try:
                        keys = list(shared_dict.keys())
                        if keys:
                            shared_dict.pop(keys[0], None)
                    except Exception:
                        # Manager may be shutting down; ignore eviction
                        pass

    # ------------------------------------

    def decorator(func: Callable[P, R]) -> Callable[P, R]:
        @wraps(func)
        def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
            key = _serialize_params(*args, **kwargs)
            val = _get(key)
            if val is not _MISS and val is not None:
                try:
                    if validator is None or validator(val, args, kwargs):
                        return cast(R, val)  # cache hit & still valid
                except Exception:
                    # func.__name__ is not part of the Callable protocol; the
                    # wrapped object is always a function in practice.
                    suppress_repeated(
                        f"cache validator failed for {getattr(func, '__name__', func)}"
                    )
            # miss / invalid -------------------------------------------------------------------
            result = func(*args, **kwargs)
            # Never store a failed computation. Caching None used to be
            # indistinguishable from a miss on the next lookup: the validator
            # ran against None, raised, and the entry was recomputed on every
            # single call forever. Leave the slot empty instead so the next
            # caller retries at most once per ttl.
            if result is not None:
                _put(key, cast(CachedData, result))
            return result

        return wrapper

    return decorator

# ``cached`` wraps any callable with the same signature; the ParamSpec keeps the
# wrapped function's parameter list and return type intact at every call site.
