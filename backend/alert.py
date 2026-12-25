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
import json
import logging
import queue
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, cast

import websockets
from fastapi import Depends

import db
from alert_evaluate import alert_evaluate
from app_types import (
    AlertEvaluationData,
    AlertRow,
    AlertSettings,
    AlertTask,
    NewAlert,
)
from config import Config
from log import setup_logging
from worker_thread import Worker, WorkerThread, TaskProcessor

# alert id -> the live websocket client subscribed to it. Written by
# websocket_subscribe, read by process_queue on the "update" path.
ALERT_DATA: dict[int, AlertEvaluationData] = {}


# Websocket Subscribe
async def websocket_subscribe(
    task_queue: asyncio.Queue[AlertTask], alert: AlertRow | NewAlert, i: int
) -> None:
    # url = f"ws://{alert['settings']['dataProviderConfig']['url']}/websocket/"
    url = alert["settings"]["dataProviderConfig"]["full_url"]
    logging.info(f"Connecting to {url}")

    for _ in range(3):  # try 3 times
        try:
            async with websockets.connect(url) as ws:
                alert_id = alert["id"]
                if alert_id is not None:
                    ALERT_DATA[alert_id] = {"websocket_client": ws}
                # Send data to the WebSocket server
                logging.info(
                    f"subscribing to... {alert['settings']['dataProviderConfig']['data']}"
                )
                await ws.send(
                    json.dumps(alert["settings"]["dataProviderConfig"]["data"])
                )

                # Listen for updates from the WebSocket server
                async for message in ws:
                    task_queue.put_nowait(
                        cast(
                            AlertTask,
                            {"action": "update", "message": message, "alert": alert},
                        )
                    )  # Add message to the task_queue

            break  # if connection is successful, break the loop

        except ConnectionRefusedError:
            logging.error(f"Websocket subscribe connection failed. Retrying... {url}")
            await asyncio.sleep(1)  # wait for 1 second before retrying

        except Exception as e:
            logging.error(f"Websocket subscribe failed: {e}. Retrying... {url}")
            await asyncio.sleep(1)  # wait for 1 second before retrying

    else:
        logging.error(f"Failed to connect after 3 attempts: {url}")


# Process new tasks as they arrive
async def process_queue(async_queue: asyncio.Queue[AlertTask], i: int) -> None:
    dbconn = db.create_connection(Config.DB)
    while True:
        try:
            task: AlertTask = await async_queue.get()

            action = task["action"]

            if action == "done":
                break
            elif action == "new_alert":
                expire_date = datetime.now(timezone.utc) + timedelta(
                    minutes=int(Config.EXPIRE_ALERT_IN_MINUTES)
                )
                alert = db.add_alert(dbconn, task["settings"], expire_date)
                asyncio.create_task(websocket_subscribe(async_queue, alert, i))
            elif action == "alert":
                alert = db.get_alert_by_id(dbconn, task["alert_id"])
                if alert is not None:
                    asyncio.create_task(websocket_subscribe(async_queue, alert, i))
            elif action == "update":
                message = json.loads(task["message"])
                alert = task["alert"]
                data = ALERT_DATA[alert["id"]]

                try:
                    alert_evaluate(dbconn, message, alert, data)
                except Exception as e:
                    logging.error(f"Failed to evaluate alert {alert['id']}: {e}")

        except Exception as e:
            logging.error(f"Error processing task: {e}")
            raise


def trigger_worker(task_queue: queue.Queue[AlertTask], task: AlertTask) -> None:
    task_queue.put_nowait(task)


# Call this function when you want to stop the workers.
def stop_workers(
    task_queue: queue.Queue[AlertTask], threads: list[threading.Thread]
) -> None:
    for _ in threads:
        task_queue.put({"action": "done"})

    for t in threads:
        t.join()


def init_alerts(task_queue: queue.Queue[AlertTask], dbconn: sqlite3.Connection) -> None:
    alerts = db.get_alerts(dbconn)
    logging.info(f"Number of alerts: {len(alerts)}")
    for alert in alerts:
        trigger_worker(task_queue, {"action": "alert", "alert_id": alert["id"]})


def get_queue_wrapper() -> tuple[queue.Queue[AlertTask], list[WorkerThread[AlertTask]]]:
    if "alert" not in Worker.instances:
        Worker("alert", int(Config.ALERT_WORKERS), process_queue)
    return Worker.instances["alert"].queue


def init() -> None:
    queue = get_queue_wrapper()
    dbconn = db.create_connection(Config.DB)
    init_alerts(queue[0], dbconn)
