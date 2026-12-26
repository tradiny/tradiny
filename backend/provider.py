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

import queue as _queue_module
from threading import Thread, Event
from multiprocessing import Process
from multiprocessing import Queue as MPQueue
from typing import Any, override

import os
import signal
import asyncio
import time
import logging
from queue import Empty

from app_types import ProviderMessage, Stream


from config import Config
from app.globals import providers
from app.handlers import handle_message_from_provider

# Number of concurrent in-flight get_history requests a single provider may run.
# These are plain I/O-bound HTTP calls; the provider process services them all on
# one asyncio event loop, so this is now a loop-level concurrency limit rather
# than a thread-pool size. It is also the restart threshold in MonitoringThread
# (HANDLER_CONCURRENCY + 1), which stays sane at this value.
HANDLER_CONCURRENCY = 32

# Cross-process queue type. The provider queues must be real mp.Queue objects
# so the parent (MonitoringThread) and the child (Provider process) share them:
# under the "fork" start method the child inherits the parent's queue objects,
# and mp.Queue's pipe/semaphore machinery keeps both ends in sync. A plain
# queue.Queue would be copy-on-write across the fork, so puts in one process
# would never be seen by the other. mp.Queue is only subscriptable in type
# positions (it is a factory function at runtime), hence the alias.
QueueType = MPQueue


class MonitoringThread(Thread):
    provider_class: type[Provider]
    provider_config: str
    threshold: int
    no_response_timeout: int
    check_interval: int

    provider: Provider | None
    provider_started_event: Event
    last_response_time: float | None

    monitoring_request_queue: QueueType[str]
    monitoring_response_queue: QueueType[int]
    request_queue: QueueType[ProviderMessage]
    response_queue: QueueType[ProviderMessage]

    def __init__(
        self,
        provider_class: type[Provider],
        provider_config: str,
        threshold: int = HANDLER_CONCURRENCY + 1,
        no_response_timeout: int = 15 * 60,  # configurable, default 15 mins
        check_interval: int = 60,
    ):
        super(MonitoringThread, self).__init__()
        self.provider_class = provider_class
        self.provider_config = provider_config
        self.threshold = threshold
        self.no_response_timeout = no_response_timeout
        self.check_interval = check_interval

        self.provider = None
        self.provider_started_event = Event()
        self.last_response_time = None

        self.create_queues()

    def create_queues(self) -> None:
        # The queues must cross the process boundary: MonitoringThread (parent)
        # puts requests and reads responses; the Provider process (child) does
        # the opposite. mp.Queue carries the data through its pipe; under the
        # "fork" start method the child inherits these exact objects, so both
        # ends stay in sync. A plain queue.Queue would be copy-on-write across
        # the fork and the two processes would never see each other's puts.
        self.monitoring_request_queue: QueueType[str] = MPQueue()
        self.monitoring_response_queue: QueueType[int] = MPQueue()
        self.request_queue: QueueType[ProviderMessage] = MPQueue()
        self.response_queue: QueueType[ProviderMessage] = MPQueue()

    @override
    def run(self) -> None:
        # MonitoringThread.run executes in the *parent* process: it supervises
        # the provider child process (restart on no-response / overload) and
        # polls the active-request count. The provider child runs Provider.run.
        self.provider = self.spawn_provider()
        self.provider_started_event.set()
        self.last_response_time = time.time()

        while True:
            time.sleep(self.check_interval)

            try:
                self.monitoring_request_queue.put("get_active_requests")
                active_requests = self.monitoring_response_queue.get(timeout=10)

                # We got a response, so update the last successful response time
                self.last_response_time = time.time()

                if active_requests > self.threshold:
                    logging.info(
                        f"Active requests {active_requests} reached threshold {self.threshold}. Restarting provider."
                    )
                    self.restart_provider()

            except Empty:

                # If we have not received anything for too long, restart anyway
                elapsed = time.time() - (self.last_response_time or 0.0)
                if elapsed >= self.no_response_timeout:
                    logging.warning(
                        f"No response received for {elapsed:.0f} seconds "
                        f"(timeout={self.no_response_timeout}s). Restarting provider."
                    )
                    self.restart_provider()
                    self.last_response_time = time.time()

            except Exception as e:
                logging.error(f"Error: {e}")

    def spawn_provider(self) -> Provider:
        # The queues were created in __init__ (parent) and are inherited by the
        # child through fork. The child's Provider.run reads them via the
        # attributes set below — no queue recreation happens in the child.
        provider = self.provider_class()
        provider.set_monitoring_request_queue(self.monitoring_request_queue)
        provider.set_monitoring_response_queue(self.monitoring_response_queue)
        provider.set_request_queue(self.request_queue)
        provider.set_response_queue(self.response_queue)
        provider.start()

        return provider

    def restart_provider(self) -> None:
        provider = self.provider
        if provider is not None and provider.pid is not None:
            os.kill(provider.pid, signal.SIGTERM)
            provider.join()

        self.provider_started_event.clear()
        self.provider = self.spawn_provider()

    def wait_for_provider_start(self) -> None:
        self.provider_started_event.wait()

    def request(self, message: ProviderMessage) -> None:
        self.request_queue.put(message)


class Provider(Process):
    # Subclasses define these; the base class only declares them so type
    # checking of the shared run/dispatch machinery works. ``streams`` is not
    # declared here because dict is invariant in its value type and each
    # provider uses a different stream class (BinanceStream, HyperliquidStream,
    # or a channel-name string for polygon). The base ``_drain_streams`` uses
    # getattr() to access it, so no declaration is needed.
    key: str
    type: str

    active_requests: int

    def init(self) -> None:
        """Hook for subclasses to set up their client/streams."""
        ...

    async def start_streaming(self, *args, **kwargs) -> None:
        """Hook for subclasses to open a stream for (symbol, interval)."""
        ...

    async def on_close(self, *args, **kwargs) -> None:
        """Hook for subclasses to handle a stream close."""
        ...

    async def no_update(self, *args, **kwargs) -> None:
        """Hook for subclasses to handle a missing-update notification."""
        ...

    async def get_history(self, *args, **kwargs):
        """Hook for subclasses to fetch historical klines."""
        ...

    monitoring_request_queue: QueueType[str]
    monitoring_response_queue: QueueType[int]
    request_queue: QueueType[ProviderMessage]
    response_queue: QueueType[ProviderMessage]

    def __init__(self):
        super(Provider, self).__init__()

        self.active_requests = 0

    def set_monitoring_request_queue(self, queue: QueueType[str]) -> None:
        self.monitoring_request_queue = queue

    def set_monitoring_response_queue(self, queue: QueueType[int]) -> None:
        self.monitoring_response_queue = queue

    def set_request_queue(self, queue: QueueType[ProviderMessage]) -> None:
        self.request_queue = queue

    def set_response_queue(self, queue: QueueType[ProviderMessage]) -> None:
        self.response_queue = queue

    def run_async(self, coro):
        """Run a provider coroutine from a synchronous caller.

        Provider data-fetching methods (get_dataset, get_history, ...) are
        coroutine functions because the provider process runs a single asyncio
        event loop. When the *parent* process needs their result synchronously
        (e.g. populate.py building the data-entity catalog), it has no running
        loop, so we spin one up here and drive the coroutine to completion.
        """
        return asyncio.run(coro)

    @override
    def run(self) -> None:
        logging.info(f"Starting provider {self.key}.")
        self.init()

        # Each provider process runs a single asyncio event loop. All I/O (HTTP
        # history fetches and websocket streams) is async, so there is no thread
        # pool here — the loop services concurrent requests via tasks. The
        # process boundary is what keeps a stuck/crashed provider from taking the
        # whole server down (MonitoringThread restarts it).
        try:
            asyncio.run(self._event_loop())
        except KeyboardInterrupt:
            pass

    async def _event_loop(self) -> None:
        # Concurrency limit for in-flight get_history requests, matching the old
        # thread-pool size. Streams run as long-lived tasks outside this limit.
        semaphore = asyncio.Semaphore(HANDLER_CONCURRENCY)

        stop_event = asyncio.Event()
        loop = asyncio.get_running_loop()

        def _poll_monitoring() -> None:
            try:
                request = self.monitoring_request_queue.get_nowait()
                if request == "get_active_requests":
                    self.monitoring_response_queue.put(self.active_requests)
            except Empty:
                pass
            except Exception as e:
                logging.error(f"Error polling monitoring queue: {e}")
            finally:
                if not stop_event.is_set():
                    loop.call_later(1.0, _poll_monitoring)

        def _poll_requests() -> None:
            # Drain the request queue without blocking the loop on a thread:
            # mp.Queue.get_nowait() is non-blocking, so we poll it on a timer.
            try:
                while True:
                    message = self.request_queue.get_nowait()
                    asyncio.create_task(self._dispatch(semaphore, stop_event, message))
            except Empty:
                pass
            except Exception as e:
                logging.error(f"Error polling request queue: {e}")
            finally:
                if not stop_event.is_set():
                    loop.call_later(0.1, _poll_requests)

        _poll_monitoring()
        _poll_requests()

        await stop_event.wait()
        await self._drain_streams()

    async def _dispatch(
        self,
        semaphore: asyncio.Semaphore,
        stop_event: asyncio.Event,
        message: ProviderMessage,
    ) -> None:
        try:
            self.active_requests += 1

            if message["action"] == "stop":
                stop_event.set()
                return

            if message["action"] == "start_streaming":
                await semaphore.acquire()
                try:
                    await self.start_streaming(*message["args"])
                finally:
                    semaphore.release()

            elif message["action"] == "on_close":
                await semaphore.acquire()
                try:
                    await self.on_close(*message["args"])
                finally:
                    semaphore.release()

            elif message["action"] == "no_update":
                await semaphore.acquire()
                try:
                    await self.no_update(*message["args"])
                finally:
                    semaphore.release()

            else:
                await self._handle_message(semaphore, message)
        finally:
            self.active_requests -= 1

    async def _drain_streams(self) -> None:
        # Close any provider-level websocket streams still open so the process
        # can exit cleanly. Providers expose their streams via a class attribute.
        streams = getattr(type(self), "streams", None)
        if isinstance(streams, dict):
            for stream in list(streams.values()):
                try:
                    await stream.stop()
                except Exception as e:
                    logging.warning(f"Error stopping stream on shutdown: {e}")

    async def _handle_message(
        self, semaphore: asyncio.Semaphore, message: ProviderMessage
    ) -> None:
        async with semaphore:
            self.active_requests += 1

            if message["action"] == "get_history":
                try:
                    new_klines = await self.get_history(*message["args"])
                except Exception as e:
                    new_klines = []
                    logging.info(f"Error get history: {e}")

                self.respond(
                    {
                        "action": "history",
                        "ws_client": message["ws_client"],
                        "source": self.key,
                        "name": message["name"],
                        "interval": message["interval"],
                        "metadata": message["metadata"],
                        "message_type": message["message_type"],
                        "count": message["count"],
                        "end": message["end"],
                        "range": message["range"],
                        "new_klines": new_klines,
                        "future_key": message["future_key"],
                    }
                )

            else:
                logging.info(f"Unknown action: {message['action']}")

            self.active_requests -= 1

    def stop_process(self) -> None:
        self.response_queue.put({"action": "stop"})
        self.join()

    def request(self, message: ProviderMessage) -> None:
        self.request_queue.put(message)

    def respond(self, message: ProviderMessage) -> None:
        self.response_queue.put(message)


def register_provider(provider: MonitoringThread) -> None:
    if provider.provider is not None:
        providers[provider.provider.key] = provider

    asyncio.ensure_future(handle_message_from_provider(provider))


def initialize_provider(
    config_key: str, provider_module: str, provider_class: str, require_api_key: bool = True
) -> MonitoringThread | None:
    if require_api_key:
        if not getattr(Config, config_key):
            return None

    provider_cls = getattr(
        __import__(provider_module, fromlist=[provider_class]), provider_class
    )
    logging.info(f"Starting process for provider {provider_cls.key}.")

    # Start monitoring process with provider class
    monitor = MonitoringThread(provider_cls, config_key)
    monitor.start()

    monitor.wait_for_provider_start()

    return monitor


def initialize_providers() -> list[MonitoringThread]:
    _providers: list[MonitoringThread] = []
    provider_configs = [
        ("CSV_FOLDER_PATH", "data_providers.csv", "CSVProvider", True),
        ("POLYGON_IO_API_KEY", "data_providers.polygon", "PolygonProvider", True),
        ("BINANCE_API_KEY", "data_providers.binance", "BinanceProvider", True),
        ("dummy", "data_providers.hyperliquid", "HyperliquidProvider", False),
    ]

    for env_key, config_path, provider_class, require_api_key in provider_configs:
        provider = initialize_provider(
            env_key, config_path, provider_class, require_api_key
        )
        if provider:
            _providers.append(provider)

    return _providers
