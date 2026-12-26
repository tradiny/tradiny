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

import logging
import json
import asyncio
from queue import Queue
from typing import Any, cast
from datetime import datetime, timedelta, timezone
from collections import defaultdict
from fastapi import APIRouter
from fastapi import Depends
from fastapi import WebSocket
from fastapi import WebSocketDisconnect

from app_types import (
    AlertQueue,
    AlertSettings,
    AlertTask,
    ClientMessage,
    DataRequestMessage,
    HistoryRequestMessage,
    IndicatorRequestMessage,
    OptimizeRequestMessage,
    ScannerQueue,
)

from db import search_data_entities, get_metadata
from config import Config
from openai_gpt import query, query_reply
from alert import (
    get_queue_wrapper as get_alert_queue_wrapper,
    trigger_worker as trigger_alert_worker,
)
from vapid import get as get_vapid_public_key
from scanner import (
    get_queue_wrapper as get_scanner_queue_wrapper,
    trigger_worker as trigger_scanner_worker,
    ScanQueueFull,
)
from security import (
    LimitedSizeDict,
    register_request,
    is_request_allowed,
    is_ip_address_whitelisted,
)

from .connection import safe_send_message, conn
from .globals import dbconn, providers, indicator_fetcher
from .handlers import (
    send_historical_data,
    optimize_indicator_params,
    _do_indicator,
    _do_optimize_indicator_params,
)


websocket_router = APIRouter()

ip_conns: dict[str, int] = {}
last_alert_created = datetime.now(timezone.utc).strftime("%Y-%m-%d")
ip_alerts: dict[str, int] = {}
ip_requests: LimitedSizeDict[str, list[float]] = LimitedSizeDict(max_size=100000)
data_requests: LimitedSizeDict[str, list[float]] = LimitedSizeDict(max_size=100000)


@websocket_router.websocket("/websocket/")
async def websocket_endpoint(
    websocket: WebSocket,
    alert_queue=Depends(get_alert_queue_wrapper),
    scanner_queue=Depends(get_scanner_queue_wrapper),
):
    await conn.connect(websocket)

    client_ip = websocket.client.host if websocket.client else "unknown"

    if not is_ip_address_whitelisted(
        client_ip, Config.WHITELIST_IP
    ) and not is_request_allowed(
        Config.MAX_REQUESTS_PER_IP_PER_HOUR, ip_requests, client_ip
    ):
        logging.warning(f"Too many requests: {client_ip}")
        await safe_send_message(
            websocket,
            json.dumps({"type": "notification", "message": "Error: Too many requests"}),
        )
        conn.disconnect(websocket)
        return

    if not is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP):
        register_request(ip_requests, client_ip)

    if (
        not is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP)
        and client_ip in ip_conns
        and ip_conns[client_ip] >= int(Config.MAX_SIMULTANEOUS_CONNECTIONS_PER_IP)
    ):
        logging.warning(f"Max simultaneous connections reached: {client_ip}")
        await safe_send_message(
            websocket,
            json.dumps(
                {
                    "type": "notification",
                    "message": "Error: Max simultaneous connections reached",
                }
            ),
        )
        conn.disconnect(websocket)
        return

    if not is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP):
        if not client_ip in ip_conns:
            ip_conns[client_ip] = 0
        ip_conns[client_ip] += 1
        logging.info(f"{client_ip} connected {ip_conns[client_ip]}x")

    try:
        while True:
            text = await websocket.receive_text()
            data = json.loads(text)
            await handle_message(websocket, data, alert_queue, scanner_queue)
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logging.error(f"WebSocket error: {e}")
        raise e
    finally:
        if client_ip in ip_conns:
            ip_conns[client_ip] -= 1

        conn.disconnect(websocket)


async def handle_message(
    websocket: WebSocket,
    data: list[ClientMessage],
    alert_queue: AlertQueue,
    scanner_queue: ScannerQueue,
):
    handle_first = ["data"]
    tasks = []

    # Handle 'data' type messages first
    for d in [d for d in data if d.get("type") in handle_first]:
        task = asyncio.create_task(
            process_message(websocket, d, alert_queue, scanner_queue)
        )
        tasks.append(task)

    # Await all 'data' type message handling tasks
    await asyncio.gather(*tasks, return_exceptions=True)

    # Handle all other types of messages
    for d in [d for d in data if d.get("type") not in handle_first]:
        task = asyncio.create_task(
            process_message(websocket, d, alert_queue, scanner_queue)
        )
        await task


async def process_message(
    websocket: WebSocket,
    d: ClientMessage,
    alert_queue: AlertQueue,
    scanner_queue: ScannerQueue,
):
    global data_requests
    global last_alert_created
    global ip_alerts

    def send_message_in_parts(websocket):
        async def _(chunk):
            if chunk:
                await safe_send_message(
                    websocket,
                    json.dumps({"type": "prompt_response", "response": chunk}),
                )
                logging.debug(f"Sent chunk: {chunk}")

        return _

    if d.get("type") in ["data", "data_history", "indicator", "indicator_history"]:
        client_ip = websocket.client.host if websocket.client else "unknown"

        if not is_ip_address_whitelisted(
            client_ip, Config.WHITELIST_IP
        ) and not is_request_allowed(
            Config.MAX_DATA_REQUESTS_PER_IP_PER_HOUR, data_requests, client_ip
        ):
            logging.warning(f"Too many data requests: {client_ip}")
            await safe_send_message(
                websocket,
                json.dumps(
                    {"type": "notification", "message": "Error: Too many data requests"}
                ),
            )
            return

        if not is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP):
            register_request(data_requests, client_ip)

    try:
        if d.get("type") == "search_data":
            results = search_data_entities(
                dbconn, str(d.get("search") or ""), type="data"
            )
            await safe_send_message(
                websocket, json.dumps({"type": "search_data_done", "results": results})
            )

        elif d.get("type") == "search_indicators":
            results = search_data_entities(
                dbconn, str(d.get("search") or ""), type="indicator"
            )
            await safe_send_message(
                websocket,
                json.dumps({"type": "search_indicators_done", "results": results}),
            )

        elif d.get("type") == "data":
            stream = d.get("stream", True)

            if stream:
                key = (d["source"], d["name"], d["interval"])
                if key not in conn.get_data_subscriptions(websocket):
                    conn.add_data_subscription(websocket, key)

            metadata = get_metadata(dbconn, d["source"], d["name"])

            await send_historical_data(
                websocket,
                d["source"],
                d["name"],
                d["interval"],
                d.get("count", 300),
                metadata=metadata,
                force_request_data=not stream,
            )

            if stream:
                providers[d["source"]].request(
                    {
                        "action": "start_streaming",
                        "args": (id(websocket), d["name"], d["interval"]),
                    }
                )

        elif (
            d.get("type") == "data_history"
            and d.get("name") is not None
            and d.get("interval") is not None
            and d.get("end") is not None
        ):
            await send_historical_data(
                websocket,
                d["source"],
                d["name"],
                d["interval"],
                d["count"],
                d["end"],
            )

        elif d.get("type") == "indicator" or d.get("type") == "indicator_history":
            stream = d.get("stream", True)

            if d.get("type") == "indicator":
                message_type = "indicator_init"
                if stream:
                    conn.add_indicator_subscription(websocket, d)

            else:
                message_type = "indicator_history"

            asyncio.create_task(
                _do_indicator(
                    websocket,
                    indicator_fetcher,
                    message_type,
                    d.get("id", ""),
                    d.get("indicator", {}),
                    d.get("inputs", {}),
                    d.get("dataMap", {}),
                    d.get("range", None),
                    d.get("count", 300),
                )
            )

        elif d.get("type") == "optimize_indicator_params":
            dm = d.get("dataMap") or {}
            dm_first = dm[next(iter(dm.keys()))]

            asyncio.create_task(
                _do_optimize_indicator_params(
                    websocket,
                    indicator_fetcher,
                    d.get("strategy", ""),
                    d.get("strategySettings", {}),
                    dm_first["source"],
                    dm_first["name"],
                    dm_first["interval"],
                    d.get("indicator", {}),
                    d.get("dataMap", {}),
                    d.get("history", 300),
                    d.get("dataProviderConfig", {}),
                )
            )

        elif d.get("type") == "alert":

            if datetime.now(timezone.utc).strftime("%Y-%m-%d") != last_alert_created:
                ip_alerts = {}  # reset each day
                last_alert_created = datetime.now(timezone.utc).strftime(
                    "%Y-%m-%d"
                )  # update

            client_ip = websocket.client.host if websocket.client else "unknown"

            if (
                not is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP)
                and client_ip in ip_alerts
                and ip_alerts[client_ip] >= int(Config.MAX_ALERTS_PER_IP_PER_DAY)
            ):
                logging.warning(f"Max alerts reached: {client_ip}")
                await safe_send_message(
                    websocket,
                    json.dumps(
                        {"type": "notification", "message": "Error: Max alerts reached"}
                    ),
                )
                return

            if not is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP):
                if client_ip not in ip_alerts:
                    ip_alerts[client_ip] = 0
                ip_alerts[client_ip] += 1

            if client_ip in ip_alerts:
                logging.info(f"{client_ip} number of alerts: {ip_alerts[client_ip]}")

            # The client's alert request carries the settings blob under the
            # message root; the shape is documented by AlertSettings. The
            # cast bridges the untyped client-JSON boundary once, here.
            settings: AlertSettings = cast(AlertSettings, d)
            task: AlertTask = {"action": "new_alert", "settings": settings}
            logging.info(f"Adding task {task['action']} to {alert_queue[0]}")
            trigger_alert_worker(alert_queue[0], task)

        elif d.get("type") == "vapid_public_key":
            await safe_send_message(
                websocket,
                json.dumps(
                    {
                        "type": "vapid_public_key",
                        "vapid_public_key": get_vapid_public_key(),
                    }
                ),
            )

        elif d.get("type") == "scan":

            task = {
                "action": "scan",
                "settings": d,
                "client_id": id(websocket),
                "client_ip": websocket.client.host if websocket.client else "unknown",
            }
            logging.info(f"Adding task {task['action']} to {scanner_queue[0]}")
            try:
                trigger_scanner_worker(scanner_queue[0], task)
            except ScanQueueFull:
                logging.warning("Scan rejected: scanner queue is full")
                await safe_send_message(
                    websocket,
                    json.dumps(
                        {
                            "type": "notification",
                            "message": (
                                "Error: too many scans are queued. "
                                "Wait for the current scans to finish."
                            ),
                        }
                    ),
                )

        elif d.get("type") == "scan_stop":

            task = {"action": "scan_stop", "client_id": id(websocket)}
            logging.info(f"Adding task {task['action']} to {scanner_queue[0]}")
            trigger_scanner_worker(scanner_queue[0], task)

        elif d.get("type") == "prompt":

            client_ip = websocket.client.host if websocket.client else "unknown"
            conversation_id = d.get("conversation_id")
            description = d.get("description")
            prompt = d.get("prompt")
            img = d.get("img")

            response = await query(
                client_ip,
                conversation_id,
                f"""
                You are a data analyst specializing in technical analysis, interpreting market data to identify trends and make decisions based on chart patterns, indicators, and statistical metrics.
                Your task is to analyze the provided chart.
                The provided chart includes:
                {description}
                """,
                f"""{prompt}""",
                img,
                model=Config.OPENAI_MODEL,
                max_tokens=1000,
                on_chunk=send_message_in_parts(websocket),
            )

        elif d.get("type") == "prompt_reply":

            client_ip = websocket.client.host if websocket.client else "unknown"
            conversation_id = d.get("conversation_id")
            prompt = d.get("prompt")
            response = await query_reply(
                client_ip,
                conversation_id,
                f"""{prompt}""",
                model=Config.OPENAI_MODEL,
                max_tokens=1000,
                on_chunk=send_message_in_parts(websocket),
            )

    except asyncio.CancelledError:
        logging.error("Task was cancelled")
