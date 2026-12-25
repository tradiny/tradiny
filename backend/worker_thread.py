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

import asyncio
import logging
import queue
import threading
from collections.abc import Awaitable, Callable
from typing import Any, ClassVar, Generic, TypeVar, override

import db

T = TypeVar("T")


def queue_to_async(
    async_queue: asyncio.Queue[T], task_queue: queue.Queue[T], loop: asyncio.AbstractEventLoop
) -> None:
    while True:
        try:
            task = task_queue.get()  # blocking get
            asyncio.run_coroutine_threadsafe(async_queue.put(task), loop)
        except Exception as e:
            logging.error(f"queue_to_async error: {str(e)}")
            logging.info("Stopping queue_to_async")
            break


class QueueFull(Exception):
    """Raised when a bounded task queue has no room for a new task."""


# The per-worker task processor: consumes tasks from the asyncio queue until the
# worker is told to stop (or raises, which ends the worker).
TaskProcessor = Callable[[asyncio.Queue[T], int], Awaitable[None]]


class WorkerThread(threading.Thread, Generic[T]):
    def __init__(
        self, task_queue: queue.Queue[T], i: int, process_queue: TaskProcessor[T]
    ):
        super().__init__()
        self.loop = asyncio.new_event_loop()
        self.task_queue = task_queue
        self.i = i
        self.process_queue = process_queue

    @override
    def run(self) -> None:
        asyncio.set_event_loop(self.loop)
        try:
            self.loop.run_until_complete(self.main())
        finally:
            self.loop.close()
            asyncio.set_event_loop(None)

    async def main(self) -> None:
        # Create asyncio queue
        async_queue: asyncio.Queue[T] = asyncio.Queue()

        # Create a new thread that will block on get() calls on the task_queue.
        threading.Thread(
            target=queue_to_async, args=(async_queue, self.task_queue, self.loop)
        ).start()

        # Process incoming tasks
        await self.process_queue(async_queue, self.i)


def spawn_workers(
    num: int, process_queue: TaskProcessor[T], maxsize: int = 0
) -> tuple[queue.Queue[T], list[WorkerThread[T]]]:
    task_queue: queue.Queue[T] = queue.Queue(maxsize=maxsize)

    threads: list[WorkerThread[T]] = []
    for i in range(num):
        worker_thread = WorkerThread(task_queue, i, process_queue)
        threads.append(worker_thread)
        worker_thread.start()

    return task_queue, threads


class Worker(Generic[T]):
    # Class-level registry keyed by worker name. Generic classes cannot expose
    # a class-level generic attribute, so the value type is pinned here.
    instances: ClassVar[dict[str, "Worker[Any]"]] = {}

    def __init__(
        self,
        key: str,
        workers: int,
        process_queue: TaskProcessor[T],
        maxsize: int = 0,
    ):
        if key not in Worker.instances:
            Worker.instances[key] = self

            self.queue = spawn_workers(workers, process_queue, maxsize=maxsize)
