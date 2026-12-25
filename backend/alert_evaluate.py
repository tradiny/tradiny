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
import sqlite3
from asyncio import create_task
from datetime import datetime, timedelta, timezone
from typing import Any, cast

from app_types import AlertDataMessage, AlertEvaluationData, AlertRow, Datapoint

from db import (
    get_alert_by_id,
    update_alert_next_tick,
    update_alert_notified_at,
    update_expiry_notification,
    update_added_notification,
)

from notification import send_notification

from rules_evaluate import rules_evaluate


def alert_evaluate(
    dbconn: sqlite3.Connection,
    message: AlertDataMessage,
    alert: AlertRow,
    data: AlertEvaluationData,
) -> None:
    fresh_alert = get_alert_by_id(dbconn, alert["id"])
    if fresh_alert is None:
        logging.error(f"Alert {alert['id']} no longer exists in the database.")
        return
    alert_message = fresh_alert["settings"]["message"]
    now = datetime.now(timezone.utc)

    expire_date = fresh_alert["expire_date"]
    if (
        fresh_alert["expiry_notification_sent_at"] is None
        and expire_date is not None
        and expire_date < now
    ):
        update_expiry_notification(dbconn, fresh_alert["id"], now)
        send_notification(
            fresh_alert["settings"]["subscription"], f"Alert expired: {alert_message}"
        )

    if expire_date is not None and expire_date < now:
        client = data.get("websocket_client")
        if client is not None:
            create_task(client.close())
        return

    lastDataPoint: dict[str, object] = data.setdefault("lastDataPoint", {})

    if fresh_alert["added_notification_sent_at"] is None and not lastDataPoint:
        update_added_notification(dbconn, fresh_alert["id"], now)
        send_notification(
            fresh_alert["settings"]["subscription"], f"Alert added: {alert_message}"
        )

    # The init frames carry data as a list of candles; the update frames carry
    # a single candle. The type is Datapoint | list[Datapoint], so cast at use.
    if message["type"] == "data_init":
        lastDataPoint.update(cast(Datapoint, message["data"][-1]))  # ty: ignore[invalid-argument-type]
    elif message["type"] == "indicator_init":
        lastDataPoint.update(cast(Datapoint, message["data"][-1]))  # ty: ignore[invalid-argument-type]
    elif message["type"] == "data_update":
        lastDataPoint.update(cast(Datapoint, message["data"]))
    elif message["type"] == "indicator_update":
        lastDataPoint.update(cast(Datapoint, message["data"]))
    data["lastDataPoint"] = lastDataPoint

    rules = fresh_alert["settings"]["rules"]
    operators = fresh_alert["settings"]["operators"]
    indicators = fresh_alert["settings"]["indicators"]

    result, _ = rules_evaluate(rules, operators, indicators, lastDataPoint)

    if result and fresh_alert["next_tick"] == 1:
        logging.info(f"alert {fresh_alert['id']} matched")
        update_alert_next_tick(dbconn, fresh_alert["id"], 0)

        send_notification(fresh_alert["settings"]["subscription"], alert_message)

    if not result and fresh_alert["next_tick"] == 0:
        update_alert_next_tick(dbconn, fresh_alert["id"], 1)
