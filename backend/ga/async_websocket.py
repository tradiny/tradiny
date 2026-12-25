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

"""Background event loop owning an asyncio ``websockets`` connection.

pygad invokes the user ``fitness_func`` synchronously (and, with
``parallel_processing=["thread", N]``, from a thread pool). The oscillator
fitness needs to talk to the Tradiny server over a websocket, but the user has
mandated the async ``websockets`` library rather than the sync ``websocket-client``.

This module bridges the two: a single dedicated thread runs one asyncio event
loop that holds the async websocket connection, and synchronous callers submit
coroutines onto that loop with ``run_coroutine_threadsafe``. The websocket I/O
is therefore fully async; only the hand-off from pygad's sync worker is blocking.
"""

import asyncio
import threading

from websockets.asyncio.client import connect as ws_connect


class AsyncWebsocketBridge:
    """Owns an asyncio websocket on a background loop; exposes a sync submit()."""

    def __init__(self, url, timeout=10):
        self.url = url
        self.timeout = timeout
        self._loop = asyncio.new_event_loop()
        self._ready = threading.Event()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()
        if not self._ready.wait(timeout=30):
            raise RuntimeError("Async websocket bridge loop failed to start")

    def _run_loop(self):
        asyncio.set_event_loop(self._loop)
        self._ready.set()
        try:
            self._loop.run_forever()
        finally:
            try:
                self._loop.run_until_complete(self._loop.shutdown_asyncgens())
            finally:
                self._loop.close()

    def submit(self, coro, timeout=None):
        """Run *coro* on the background loop and block until it completes."""
        if timeout is None:
            timeout = self.timeout
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return future.result(timeout=timeout)

    def close(self):
        try:
            self.submit(self._aclose())
        finally:
            self._loop.call_soon_threadsafe(self._loop.stop)
            self._thread.join(timeout=10)

    async def _aclose(self):
        # No persistent connection is held between submit() calls; nothing to
        # tear down here. Present so close() has a well-defined coroutine.
        return None


class AsyncWebsocketConnection:
    """A request/response websocket client driven from synchronous code.

    Each ``send_and_receive`` opens a fresh asyncio websocket, sends one JSON
    message and reads until a matching response arrives (or the timeout elapses).
    This mirrors the blocking send/recv loop the oscillator fitness used with
    ``websocket-client``, but the socket I/O is async ``websockets``.
    """

    def __init__(self, url, timeout=10):
        self.url = url
        self.timeout = timeout
        self._bridge = AsyncWebsocketBridge(url, timeout=timeout)

    def send_and_receive(self, payload, expected_type=None, timeout=None):
        """Send *payload* (JSON-serialisable) and return the first matching message.

        *payload* is sent as a JSON array (matching the server's request format).
        Reads messages until one with ``type == expected_type`` arrives, or the
        timeout expires. Returns the decoded message, or None on timeout/error.
        """
        if timeout is None:
            timeout = self.timeout
        return self._bridge.submit(self._exchange(payload, expected_type, timeout), timeout=timeout + 5)

    async def _exchange(self, payload, expected_type, timeout):
        import json

        try:
            async with ws_connect(self.url, open_timeout=timeout) as ws:
                await ws.send(json.dumps([payload]))
                import time

                start = time.monotonic()
                while time.monotonic() - start < timeout:
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
                    except asyncio.TimeoutError:
                        continue
                    if not raw:
                        continue
                    try:
                        message = json.loads(raw)
                    except (json.JSONDecodeError, TypeError):
                        continue
                    if expected_type is None or message.get("type") == expected_type:
                        return message
                return None
        except Exception:
            return None

    def close(self):
        self._bridge.close()
