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
import asyncio
import logging
import queue
import websockets
import copy
import re
import time
from collections.abc import Mapping, Sequence
from typing import Any
from starlette.websockets import WebSocketState, WebSocketDisconnect

from config import Config
import db
from app_types import ScannerTask
from db import search_data_entities
from security import is_ip_address_whitelisted
from worker_thread import Worker, WorkerThread

from app.globals import clients
from app.connection import safe_send_message

from rules_evaluate import rules_evaluate

scanner_status: dict[int, str] = {}


class ScanAdmissionError(Exception):
    """Raised when a scan is rejected by the per-IP admission control."""


class ScanQueueFull(Exception):
    """Raised when the bounded scanner queue cannot accept another task."""


class _AdmissionControl:
    """Per-IP cap on concurrent scans plus an hourly start budget.

    Scans used to be unrate-limited and unbounded: each one walked up to every
    data entity (8k+ in a populated DB) and opened its own websocket per
    candidate, while the queue that fed them was unbounded. One client scanning
    repeatedly could therefore starve every other connection. This admits at
    most MAX_CONCURRENT_SCANS_PER_IP scans per IP and at most
    MAX_SCANS_PER_IP_PER_HOUR starts per IP.

    Whitelisted IPs (WHITELIST_IP plus all private-range addresses — see
    security.is_ip_address_whitelisted) bypass the caps, matching every other
    rate limit in the app. Without this exemption a self-hosted deployment on
    a private Docker network would be subject to limits meant for abusive
    public clients.
    """

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._active: dict[str, int] = {}
        self._starts: dict[str, list[float]] = {}

    async def acquire(self, client_ip: str) -> None:
        if is_ip_address_whitelisted(client_ip, Config.WHITELIST_IP):
            return

        limit = int(Config.MAX_CONCURRENT_SCANS_PER_IP)
        hourly = int(Config.MAX_SCANS_PER_IP_PER_HOUR)
        now = time.time()

        async with self._lock:
            recent = [t for t in self._starts.get(client_ip, []) if now - t < 3600]
            if len(recent) >= hourly:
                raise ScanAdmissionError(
                    f"scan limit reached: at most {hourly} scans per hour"
                )

            active = self._active.get(client_ip, 0)
            if active >= limit:
                raise ScanAdmissionError(
                    f"scan limit reached: at most {limit} scan(s) running "
                    "at once for this IP"
                )

            self._active[client_ip] = active + 1
            recent.append(now)
            self._starts[client_ip] = recent

    async def release(self, client_ip: str) -> None:
        async with self._lock:
            active = self._active.get(client_ip, 0)
            if active <= 1:
                self._active.pop(client_ip, None)
            else:
                self._active[client_ip] = active - 1


_admission = _AdmissionControl()


def replace_all_in_obj(
    obj: Mapping[Any, Any] | Sequence[Any],  # no-any: recursive structural rewrite of arbitrary JSON; keys and values are heterogeneous by construction
    target_value: str,
    replacement_value: str,
    visited: dict[int, Any] | None = None,  # no-any: cycle-detection map from object id to the rewritten object; values are the arbitrary JSON nodes being rebuilt
) -> Any:  # no-any: returns whichever JSON node shape was passed in (str, dict or list)
    if visited is None:
        visited = {}

    obj_id = id(obj)
    if obj_id in visited:
        return visited[obj_id]

    if isinstance(obj, str):
        return re.sub(re.escape(target_value), replacement_value, obj)

    if isinstance(obj, Mapping):
        result: dict[Any, Any] = {}  # no-any: mirrors the input Mapping's arbitrary key/value types
        visited[obj_id] = result
        for key, value in obj.items():
            new_key = (
                key.replace(target_value, replacement_value)
                if isinstance(key, str)
                else key
            )
            if isinstance(value, str):
                result[new_key] = re.sub(
                    re.escape(target_value), replacement_value, value
                )
            else:
                result[new_key] = replace_all_in_obj(
                    value, target_value, replacement_value, visited
                )
        return result

    # Not a Mapping, not a str -> a Sequence by construction.
    result = []
    visited[obj_id] = result
    for item in obj:
        result.append(
            replace_all_in_obj(item, target_value, replacement_value, visited)
        )
    return result


def _stopped(client_id: int) -> bool:
    return scanner_status.get(client_id) == "stop"


def _mark_stopped(client_id: int) -> None:
    scanner_status.pop(client_id, None)


def _build_data_request(d, source, name):
    """One candidate's data-provider request, with the source/name substituted."""
    di = copy.deepcopy(d)
    if source is not None and source != _anchor_source(d):
        di = replace_all_in_obj(di, _anchor_source(d), source)
    if name is not None and name != _anchor_name(d):
        di = replace_all_in_obj(di, _anchor_name(d), name)
    data_request = di["dataProviderConfig"]["data"]
    for dr in data_request:
        dr["stream"] = False  # disable streaming new data
    return di, data_request


def _anchor_source(d):
    for data in d["dataProviderConfig"]["data"]:
        if data["type"] == "data":
            return data["source"]
    return None


def _anchor_name(d):
    for data in d["dataProviderConfig"]["data"]:
        if data["type"] == "data":
            return data["name"]
    return None


async def _fetch_batch(url, requests, expected_per_candidate, timeout):
    """Fetch several candidates over ONE websocket connection.

    ``requests`` is a list of per-candidate data-request payloads. Each request
    is sent in order and its init messages are read back before the next is
    sent, so the server's per-connection request/response ordering is preserved
    while the TCP+WS handshake is paid once per batch instead of once per
    candidate. Returns a list of (last_data_point, errors), one per candidate.
    """
    results = []
    if not requests:
        return results

    try:
        async with websockets.connect(url, max_size=None) as ws:
            for data_request in requests:
                last_data_point, errors = await _fetch_one_on_socket(
                    ws, data_request, expected_per_candidate, timeout
                )
                results.append((last_data_point, errors))
    except Exception as e:
        # Connection-level failure: every candidate in this batch fails.
        logging.info(f"Batch fetch failed for {len(requests)} candidates: {e}")
        results = [({}, [f"Error: {e}"]) for _ in requests]

    return results


async def _fetch_one_on_socket(ws, data_request, expected_init_messages, timeout):
    """Send one candidate's request on an already-open socket and collect it."""
    last_data_point = {}
    errors = []
    received = 0

    async def receive():
        nonlocal received
        await ws.send(json.dumps(data_request))
        async for message in ws:
            message = json.loads(message)
            if message["type"] in ("data_init", "indicator_init"):
                if len(message["data"]) == 0:
                    errors.append("not enough data")
                else:
                    last_data_point.update(message["data"][-1])
                received += 1
            elif message["type"] == "no_data":
                break
            if received >= expected_init_messages:
                break

    try:
        await asyncio.wait_for(receive(), timeout)
    except asyncio.TimeoutError:
        errors.append(
            f"Timeout reached: did not receive all {expected_init_messages} "
            f"expected messages in {timeout} seconds."
        )
    except Exception as e:
        errors.append(f"Error: {e}")

    return last_data_point, errors


async def scan(dbconn, d, client_id, websocket):
    """
    Iterates over data entries from the database, alters the source and name
    in the existing configuration to fetch data, and evaluates it against the
    provided rules. Sends messages with progress and results to the websocket.

    Args:
        dbconn: A connection object to the database.
        d: The entire configuration object.
        client_id: The client ID, used as the websocket ID.
        websocket: The websocket connection to send messages.
    """

    data_entries = search_data_entities(
        dbconn, d.get("search"), type="data", limit=10**6
    )

    # Optional exchange filter: when the caller narrows the scan to one source,
    # prune the candidate set here — BEFORE the per-candidate candle fetch — so
    # we never pay the ~1-16s fetch cost for the other exchanges.
    requested_source = (
        str(d.get("source")).strip().casefold()
        if isinstance(d.get("source"), str)
        else ""
    )
    if requested_source:
        data_entries = [
            e
            for e in data_entries
            if str(e.get("details", {}).get("source", "")).strip().casefold()
            == requested_source
        ]

    # Hard cap on candidates. A scan over the whole book is 8k+ sequential
    # fetches; without a ceiling one scan can occupy a worker for hours and
    # queue behind every other client's work.
    max_candidates = int(Config.MAX_SCAN_CANDIDATES)
    truncated = False
    if max_candidates > 0 and len(data_entries) > max_candidates:
        data_entries = data_entries[:max_candidates]
        truncated = True

    z = len(str(len(data_entries)))

    batch_size = int(Config.SCAN_BATCH_SIZE)
    if batch_size <= 0:
        batch_size = 1
    if truncated:
        logging.info(
            f"Scan capped at {max_candidates} candidates "
            f"(MAX_SCAN_CANDIDATES); narrow the search to scan more."
        )

    url = d["dataProviderConfig"]["full_url"]
    timeout = 15

    total = len(data_entries)
    i = 0
    while i < total:
        # Check the stop signal BEFORE fetching the next batch, so a cancelled
        # scan stops at a batch boundary instead of after one more candidate.
        if _stopped(client_id):
            logging.info(
                f"Scanner for {client_id} stopped because stop signal was received."
            )
            _mark_stopped(client_id)
            return

        chunk = data_entries[i : i + batch_size]
        chunk_len = len(chunk)

        # One progress frame per batch (or per candidate when unbatched).
        try:
            await websocket.send_text(
                json.dumps(
                    {
                        "type": "scan_progress",
                        "message": (
                            f"Scanning {i+chunk_len:0{z}}/{total}"
                            if batch_size <= 1
                            else f"Scanning {min(i+batch_size, total):0{z}}/{total}"
                        ),
                    }
                )
            )
        except WebSocketDisconnect:
            logging.error("Attempted to write to a disconnected WebSocket.")
            logging.info("Scanning stopped because the client is gone")
            _mark_stopped(client_id)
            return
        except Exception as e:
            logging.error(f"Error while sending message: {e}")
            logging.info(
                "Scanning stopped because could not send message to the client"
            )
            _mark_stopped(client_id)
            return

        # Build each candidate's request. With batch_size > 1 these all share
        # one websocket connection for the batch.
        requests = []
        di_list = []
        for db_entry in chunk:
            # details is already a parsed dict (db.unserialize_data_entity).
            details = db_entry["details"]
            source = details["source"]
            name = details["name"]
            di, data_request = _build_data_request(d, source, name)
            di_list.append(di)
            requests.append(data_request)

        expected_init_messages = len(requests[0]) if requests else 0

        if expected_init_messages > 0:
            fetched = await _fetch_batch(url, requests, expected_init_messages, timeout)
        else:
            fetched = [({}, []) for _ in requests]

        for j, (db_entry, di) in enumerate(zip(chunk, di_list)):
            last_data_point, errors = fetched[j]

            # details is already a parsed dict (db.unserialize_data_entity).
            details = db_entry["details"]
            name_label = di.get("name_label") or details.get(
                "name_label", details["name"]
            )

            if len(errors):
                logging.info(
                    f"While scanning {name_label} skipped because {' and '.join(errors)}"
                )
                continue

            rules = di["rules"]
            operators = di["operators"]
            indicators = di["indicators"]

            # A single candidate with a dirty value (e.g. a date string where a
            # number is expected) must never abort a book-wide scan: isolate the
            # per-candidate evaluation so one bad coin is skipped, not fatal.
            try:
                result, data_values = rules_evaluate(
                    rules, operators, indicators, last_data_point
                )
            except Exception as e:
                logging.info(
                    f"While scanning {name_label} skipped because rule "
                    f"evaluation failed: {e}"
                )
                continue

            if result:
                try:
                    await websocket.send_text(
                        json.dumps(
                            {
                                "type": "scan_result",
                                "data": db_entry,
                                "data_values": data_values,
                            }
                        )
                    )
                except WebSocketDisconnect:
                    logging.error("Attempted to write to a disconnected WebSocket.")
                    logging.info("Scanning stopped because the client is gone")
                    _mark_stopped(client_id)
                    return
                except Exception as e:
                    logging.error(f"Error while sending message: {e}")
                    logging.info(
                        "Scanning stopped because could not send message to the client"
                    )
                    _mark_stopped(client_id)
                    return

        i += batch_size

    # Terminal frame: the candidate loop has finished, so tell the client it
    # can return immediately instead of waiting out a silence/quiesce window.
    # Guarded exactly like the scan_progress / scan_result sends above.
    try:
        await websocket.send_text(json.dumps({"type": "scan_done"}))
    except WebSocketDisconnect:
        logging.error("Attempted to write to a disconnected WebSocket.")
        logging.info("Scanning stopped because the client is gone")
        _mark_stopped(client_id)
        return
    except Exception as e:
        logging.error(f"Error while sending message: {e}")
        logging.info(
            "Scanning stopped because could not send message to the client"
        )
        _mark_stopped(client_id)
        return


async def process_queue(async_queue: asyncio.Queue[ScannerTask], i: int) -> None:
    dbconn = db.create_connection(Config.DB)
    while True:
        try:
            task = await async_queue.get()

            action = task["action"]

            if action == "done":
                break
            elif action == "scan":
                client_ip = task.get("client_ip", "")
                try:
                    await _admission.acquire(client_ip)
                except ScanAdmissionError as e:
                    logging.warning(f"Scan rejected for {client_ip}: {e}")
                    # Surface the rejection in the UI: the frontend alerts on
                    # any {"type": "notification"} frame (dataprovider.js).
                    ws_client = clients.get(task["client_id"])
                    if ws_client is not None:
                        await safe_send_message(
                            ws_client["websocket"],
                            json.dumps(
                                {"type": "notification", "message": f"Error: {e}"}
                            ),
                        )
                    continue

                try:
                    scanner_status[task["client_id"]] = "running"
                    await scan(
                        dbconn,
                        task["settings"],
                        task["client_id"],
                        clients[task["client_id"]]["websocket"],
                    )
                except Exception as e:
                    logging.error(f"Failed to scan: {e}")
                finally:
                    await _admission.release(client_ip)
            elif action == "scan_stop":
                if (
                    task["client_id"] in scanner_status
                    and scanner_status[task["client_id"]] == "running"
                ):
                    scanner_status[task["client_id"]] = "stop"

        except Exception as e:
            logging.error(f"Error processing task: {e}")


def trigger_worker(task_queue: queue.Queue[ScannerTask], task: ScannerTask) -> None:
    """Enqueue a task, rejecting it rather than growing the queue without bound.

    The scanner queue used to be unbounded, so a client that started scans
    faster than they completed built an ever-growing backlog that every other
    connection then had to wait behind.
    """
    try:
        task_queue.put_nowait(task)
    except queue.Full:
        logging.warning("Scanner queue is full; rejecting scan task")
        raise ScanQueueFull()


# Call this function when you want to stop the workers.
def stop_workers(
    task_queue: queue.Queue[ScannerTask], threads: list[WorkerThread[ScannerTask]]
) -> None:
    for _ in threads:
        task_queue.put({"action": "done"})

    for t in threads:
        t.join()


def get_queue_wrapper() -> tuple[queue.Queue[ScannerTask], list[WorkerThread[ScannerTask]]]:
    if "scanner" not in Worker.instances:
        Worker(
            "scanner",
            int(Config.SCANNER_WORKERS),
            process_queue,
            maxsize=int(Config.SCAN_QUEUE_SIZE),
        )
    return Worker.instances["scanner"].queue


def init():
    get_queue_wrapper()
