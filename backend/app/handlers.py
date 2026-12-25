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
import asyncio
from queue import Empty
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd
import json
import random

from fastapi import WebSocket

if TYPE_CHECKING:
    from provider import MonitoringThread

from utils import (
    determine_data_needs,
    get_last_n_items,
    filter_data,
    filter_df,
    get_lookback_period,
    get_current_date,
    resource_path,
    generate_method_key,
)
from cache import cached
from config import Config
from db import indicators
from ga import calculate as ga_calculate
from app_types import (
    DataMap,
    DataProviderConfig,
    DataProviderMetadata,
    IndicatorDef,
    IndicatorInput,
    ProviderMessage,
    StrategySettings,
)
from indicator_inputs import declared_inputs, validate_inputs
from .data import update_in_cache, merge_data
from .fetcher import BlockingFetcher, get_shared_cache
from .globals import (
    providers,
    clients,
    historical_data_cache,
    last_update,
    last_date,
    lock,
    indicator_fetcher,
)
from .connection import safe_send_message

# In-flight history requests: generate_method_key("send_historical_data", ...) ->
# future resolved when the provider response arrives (handle_message_from_provider
# matches on message["future_key"]).
futures: dict[str, asyncio.Future[None]] = {}


async def send_historical_data(
    websocket: WebSocket,
    source: str,
    name: str,
    interval: str,
    count: int = 300,
    end: str = "now UTC",
    metadata: DataProviderMetadata | None = None,
    force_request_data: bool = False,
) -> None:
    key = generate_method_key(
        "send_historical_data",
        source,
        name,
        interval,
        count,
        end,
        r=random.randint(1, 999999),
    )
    futures[key] = asyncio.Future()

    # count = count if count > 300 else 300 # minimum
    # count += 300 # for indicators

    logging.info(f"requested {count} data points till {end}")
    message_type = "data_history" if end != "now UTC" else "data_init"

    if end != "now UTC":
        end_dt = datetime.strptime(end, "%Y-%m-%d %H:%M:%S").replace(
            tzinfo=timezone.utc
        )
    else:
        end_dt = datetime.now(timezone.utc)

    cache_key = (source, name, interval)
    cached_data = historical_data_cache.get(
        cache_key,
        {"cached_df": pd.DataFrame(), "last_fetched_time": datetime.now(timezone.utc)},
    )

    current_date = get_current_date(interval)
    request_recent_data_and_has_last_date = (
        end == "now UTC"
        and not cached_data["cached_df"].empty
        and len(cached_data["cached_df"]) >= count
        and current_date
        == cached_data["cached_df"].index[-1].strftime("%Y-%m-%d %H:%M:%S")
    )

    required_start_time = get_lookback_period(interval, end_dt, count)
    required_end_time = end_dt

    start_needed, end_needed = determine_data_needs(
        cached_data, required_start_time, required_end_time
    )

    if force_request_data or (
        not request_recent_data_and_has_last_date and (start_needed or end_needed)
    ):
        date_format = "%Y-%m-%d %H:%M:%S"  # "%d %b %Y %H:%M:%S"
        # start_needed is None only when the cache already covers the requested
        # range, which implies a non-empty cache, so the else branch is safe.
        if start_needed is not None:
            start_time_query = start_needed.strftime(date_format)
        else:
            start_time_query = cached_data["cached_df"].index[-1].strftime(date_format)
        # Update only the last candle if end_needed and we have cached data covering up to the latest full candle
        if end_needed and not cached_data["cached_df"].empty:
            last_cached_time = cached_data["cached_df"].index[-1]
            start_time_query = last_cached_time.strftime(date_format)
        end_time_query = (
            end_dt.strftime(date_format)
            if end_needed
            else required_end_time.strftime(date_format)
        )

        if end == "now UTC":
            end_time_query = end

        logging.info(f"Waiting for response from provider")
        providers[source].request(
            {
                "action": "get_history",
                "args": (name, interval, start_time_query, end_time_query, count),
                "source": source,
                "name": name,
                "interval": interval,
                "metadata": metadata if metadata is not None else {},
                "count": count,
                "end": end,
                "message_type": message_type,
                "ws_client": id(websocket),
                "range": [str(required_start_time), str(required_end_time)],
                "future_key": key,
            }
        )

        if key in futures:
            await futures[key]
            del futures[key]

    else:
        downloaded = 0
        logging.debug("hit the cache")
        if end == "now UTC":
            data_to_return = get_last_n_items(cached_data, count)
        else:
            data_to_return = filter_data(
                cached_data, required_start_time, required_end_time
            )
            logging.info(
                f"historical data downloaded {downloaded} returned {len(data_to_return)}"
            )

        await safe_send_message(
            websocket,
            json.dumps(
                {
                    "type": message_type,
                    "source": source,
                    "name": name,
                    "interval": interval,
                    "data": data_to_return,
                    "metadata": metadata,
                }
            ),
        )

        if key in futures:
            if not futures[key].done():
                futures[key].set_result(None)
            del futures[key]


async def _do_indicator(
    ws: WebSocket,
    fetcher: BlockingFetcher,
    message_type: str,
    id_: str,
    indicator: IndicatorDef,
    inputs: dict[str, IndicatorInput],
    data_map: DataMap,
    range: list[str] | None = None,
    count: int = 600,
) -> None:
    """
    Runs `send_indicator_data(...)` in the process pool and pushes its result
    back to *this* websocket.
    """
    result = await fetcher.fetch(
        send_indicator_data,
        (
            message_type,
            id_,
            indicator,
            inputs,
            data_map,
            range,
            count,
        ),
    )
    # send_indicator_data returns str | None; safe_send_message rejects None.
    # The decorated function never returns None on the success path (it sends
    # an explicit no_data frame instead), but the type says otherwise.
    await safe_send_message(ws, result if result is not None else "")


def _is_fresh(
    payload: str, args: tuple[object, ...], kwargs: dict[str, object]
) -> bool:
    # A cached indicator is only "fresh" if the last candle date of each
    # underlying data source matches the one recorded when it was computed.
    # (The previous guard required details.update_on == "close", but no
    # indicator declares update_on, so it returned False for every indicator
    # and the shared cache never hit — forcing a full recompute per candidate
    # per scan and making two concurrent scans double the CPU load. The
    # last-date comparison below is the real freshness check.)
    payload_json = json.loads(payload)
    has_cache = bool(payload_json.get("data")) and len(payload_json["data"]) > 0
    if not has_cache:
        return False

    historical_data_cache = get_shared_cache()
    data_map: DataMap = args[4]  # ty: ignore[invalid-assignment]
    for output, datasource in data_map.items():
        source = datasource["source"]
        name = datasource["name"]
        interval = datasource["interval"]
        cache_key = (source, name, interval)
        cached_data = historical_data_cache.get(cache_key, None)
        # cached_data may be None when the cache entry was evicted between the
        # cached indicator being computed and this validator running.
        has_df = cached_data is not None and not cached_data["cached_df"].empty
        if has_df:

            last_date_in_system = (
                cached_data["cached_df"].index[-1].strftime("%Y-%m-%d %H:%M:%S")
            )
            if (
                "last_dates" in payload_json
                and f"{source}-{name}-{interval}" in payload_json["last_dates"]
            ):
                last_date_in_cache = payload_json["last_dates"][
                    f"{source}-{name}-{interval}"
                ]
                if str(last_date_in_system) == str(last_date_in_cache):
                    pass
                else:
                    return False
            else:
                # print(f"last dates do not have key {source}-{name}-{interval}")
                return False
        else:
            # print("does not have DF in cache")
            return False

    return True


@cached(
    maxsize=int(Config.INDICATOR_CACHE_SIZE),
    ttl=int(Config.INDICATOR_CACHE_TTL_SECONDS),
    validator=_is_fresh,
)
def send_indicator_data(
    message_type: str,
    id: str,
    indicator: IndicatorDef,
    inputs: dict[str, IndicatorInput],
    data_map: DataMap,
    range: list[str] | None = None,
    count: int = 600,
) -> str | None:
    # Clamp inputs onto the indicator's declared space before use. A stored scan
    # config or a hand-built MCP request can carry a value the indicator rejects
    # (RSI's drift must be > 0), which used to raise on every call.
    inputs = validate_inputs(inputs, declared_inputs(indicator))

    length = 0
    if "length" in inputs:
        length = int(inputs["length"])
    if (
        count == 1 and length == 0
    ):  # case when there is no length, we need to calculate from the whole dataset
        count = 300

    last_dates = {}

    df = pd.DataFrame()
    for output, datasource in data_map.items():
        source = datasource["source"]
        name = datasource["name"]
        interval = datasource["interval"]
        column = datasource["value"]
        cache_key = (source, name, interval)
        historical_data_cache = get_shared_cache()
        cached_data = historical_data_cache.get(cache_key, None)
        if cached_data is None or cached_data["cached_df"].empty:
            return json.dumps({"type": "no_data", "id": id})

        last_dates[f"{source}-{name}-{interval}"] = (
            cached_data["cached_df"]
            .index[-1]
            .to_pydatetime()
            .strftime("%Y-%m-%d %H:%M:%S")
        )

        if range is not None and len(range) > 0:
            f = datetime.strptime(range[0], "%Y-%m-%d %H:%M:%S")
            t = (
                cached_data["cached_df"].index[-1].to_pydatetime()
            )  # datetime.strptime(range[1], "%Y-%m-%d %H:%M:%S")

            # abs_difference = np.abs(cached_data['cached_df'].index.to_pydatetime() - f)
            # index_from = np.argmin(abs_difference)
            # index_from -= (length * 2)
            # if index_from < 0: index_from = 0
            index_from = 0

            # pandas-typed Index has no to_pydatetime; the underlying object is
            # a DatetimeIndex at runtime, so cast at this single point.
            abs_difference = np.abs(
                cached_data["cached_df"].index.to_pydatetime()  # ty: ignore[missing-attribute]
                - t
            )
            index_to = np.argmin(abs_difference)

            idf = cached_data["cached_df"].iloc[index_from : index_to + 1]
            idf = pd.DataFrame(
                [[index, float(row[column])] for index, row in idf.iterrows()]
            )

        elif count:
            # idf = pd.DataFrame(
            #     [[index, float(row[column])] for index, row in cached_data['cached_df'].tail(count + (length*2)).iterrows()]
            # )
            idf = pd.DataFrame(
                [
                    [index, float(row[column])]
                    for index, row in cached_data["cached_df"].iterrows()
                ]
            )
        else:
            logging.error(f"Error: range nor count found in your request")
            continue
        idf.columns = ["Date", column]
        if df.empty:
            df = idf
        else:
            df = pd.merge(df, idf, on=["Date"], how="inner")

    if df.empty:
        logging.error("Error: No data?")
        return

    df["Date"] = df["Date"].dt.strftime("%Y-%m-%d %H:%M:%S")

    cls = indicators[indicator["id"]]["klass"]
    obj = cls()

    try:
        ret = obj.calc(df.values, **inputs)

        # Accept either a single object or a (outputs, annotations) tuple.
        if isinstance(ret, tuple):
            outputs = ret[0]
            annotations = ret[1] if len(ret) > 1 else None
        else:
            outputs = ret
            annotations = None
    except Exception as e:
        logging.error(f"Error calculating indicator: {e}")
        # Return an explicit error frame instead of None: _do_indicator passes
        # the return value to safe_send_message, and None raises "data must be
        # str, bytes-like, or iterable" so the client receives NOTHING — the
        # exact "indicator shows no readings" symptom. A no_data frame at least
        # lets the frontend surface the failure.
        return json.dumps({"type": "no_data", "id": id})

    df = pd.DataFrame()
    for i, output_description in enumerate(obj.outputs):
        if "multi" in output_description and output_description["multi"]:
            for output_description_with_data in outputs[i]:
                idf = pd.DataFrame(output_description_with_data["data"])
                if not idf.empty:
                    idf.columns = [
                        "date",
                        f"{id}-{output_description['name']}-{output_description_with_data['name']}",
                    ]
                    if df.empty:
                        df = idf
                    else:
                        df = pd.merge(df, idf, on=["date"], how="outer")
        else:
            output = outputs[i]
            idf = pd.DataFrame(output)
            if not idf.empty:
                idf.columns = ["date", f"{id}-{output_description['name']}"]
                if df.empty:
                    df = idf
                else:
                    df = pd.merge(df, idf, on=["date"], how="outer")

    df = df.replace([np.inf, -np.inf], np.nan)
    df = df.astype(object).where(pd.notnull(df), None)
    # df = df.dropna()

    if message_type == "indicator_update":
        if len(df) == 0:  # no update
            data = {}
        else:
            data = df.to_dict(orient="records")[-1]
        return json.dumps(
            {
                "type": message_type,
                "id": id,
                "data": data,
                "annotations": annotations,
                "last_dates": last_dates,
            }
        )

    else:
        X = 0
        if "length" in inputs:
            X = int(inputs["length"])
        Y = 0  # select from the end

        if range is not None and len(range) > 0:
            last_dt = df["date"].iat[-1]
            end_date = (
                last_dt
                if not df.empty
                else datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            )
            df.date = pd.to_datetime(df.date)
            df = df.set_index("date")
            df = filter_df(df, range[0], end_date)  # range[1]
        else:
            # count
            Y = count

        if len(df) == 0:  # no update
            data = []
        else:
            # df_sorted = df.sort_values(by='date').reset_index(drop=True)
            data = df.to_dict(orient="records")[X:][-Y:]

        return json.dumps(
            {
                "type": message_type,
                "id": id,
                "data": data,
                "annotations": annotations,
                "last_dates": last_dates,
            }
        )


async def handle_message_from_provider(provider: MonitoringThread) -> None:
    loop = asyncio.get_running_loop()
    while True:
        message: ProviderMessage | None = None
        try:
            message = await loop.run_in_executor(
                None, lambda: provider.response_queue.get(timeout=1)
            )

            if message["action"] == "write_message":
                for ws_client_key in message["ws_clients"]:
                    if ws_client_key in clients:
                        source = message["source"]
                        name = message["name"]
                        interval = message["interval"]

                        key = (source, name, interval)
                        last_update[key] = datetime.now(timezone.utc)

                        await safe_send_message(
                            clients[ws_client_key]["websocket"], *message["args"]
                        )

                        data = json.loads(message["args"][0])
                        is_new_date = True
                        if data["type"] == "data_update":
                            current_date = data["data"]["date"]
                            if key in last_date:
                                is_new_date = last_date[key] != current_date
                            last_date[key] = current_date

                        for indicator in clients[ws_client_key]["subscriptions"][
                            "indicators"
                        ]:
                            update = True
                            indicator_meta = indicator.get("indicator")
                            # The registry element is Unknown to ty (the
                            # clients registry crosses a process boundary), so
                            # this None guard cannot be verified statically; it
                            # is a real runtime guard against malformed client
                            # messages.
                            if indicator_meta is not None:
                                indicator_details = indicator_meta.get("details")
                                if (
                                    indicator_details is not None
                                    and indicator_details.get("update_on", None)
                                    == "close"
                                ):
                                    if not is_new_date:
                                        update = False

                            if update:
                                for key, d in indicator.get("dataMap", {}).items():
                                    if (
                                        d["source"] == source
                                        and d["name"] == name
                                        and d["interval"] == interval
                                    ):
                                        asyncio.create_task(
                                            _do_indicator(
                                                clients[ws_client_key]["websocket"],
                                                indicator_fetcher,
                                                "indicator_update",
                                                indicator.get("id", ""),
                                                indicator.get("indicator", {}),
                                                indicator.get("inputs", {}),
                                                indicator.get("dataMap", {}),
                                                None,  # range
                                                1,  # count
                                            )
                                        )
                                        break  # update once

            elif message["action"] == "data_update_merge":
                for ws_client_key in message["ws_clients"]:
                    if ws_client_key in clients:
                        cache_key = (
                            message["source"],
                            message["name"],
                            message["interval"],
                        )
                        last_update[cache_key] = datetime.now(timezone.utc)

                        cached_data = historical_data_cache.get(
                            cache_key,
                            {
                                "cached_df": pd.DataFrame(),
                                "last_fetched_time": datetime.now(timezone.utc),
                            },
                        )

                        last_datapoint_df = cached_data["cached_df"].iloc[-1]
                        last_datapoint = last_datapoint_df.to_dict()
                        last_datapoint["date"] = last_datapoint_df.name.strftime(
                            "%Y-%m-%d %H:%M:%S"
                        )

                        source = message["source"]
                        name = message["name"]
                        interval = message["interval"]

                        if (
                            last_datapoint
                            and last_datapoint["date"] == message["data"]["date"]
                        ):
                            for key in message["data"].keys():
                                if (
                                    key.endswith("high")
                                    and message["data"][key] > last_datapoint[key]
                                ):
                                    last_datapoint[key] = message["data"][key]
                                if (
                                    key.endswith("low")
                                    and message["data"][key] < last_datapoint[key]
                                ):
                                    last_datapoint[key] = message["data"][key]
                                if key.endswith("close"):
                                    last_datapoint[key] = message["data"][key]
                                if key.endswith("volume"):
                                    last_datapoint[key] += message["data"][key]

                            await safe_send_message(
                                clients[ws_client_key]["websocket"],
                                json.dumps(
                                    {
                                        "type": "data_update",
                                        "source": source,
                                        "name": name,
                                        "interval": interval,
                                        "data": last_datapoint,
                                    }
                                ),
                            )
                        else:

                            await safe_send_message(
                                clients[ws_client_key]["websocket"],
                                json.dumps(
                                    {
                                        "type": "data_update",
                                        "source": source,
                                        "name": name,
                                        "interval": interval,
                                        "data": message["data"],
                                    }
                                ),
                            )

                        for indicator in clients[ws_client_key]["subscriptions"][
                            "indicators"
                        ]:
                            for key, d in indicator.get("dataMap", {}).items():
                                if (
                                    d["source"] == source
                                    and d["name"] == name
                                    and d["interval"] == interval
                                ):

                                    asyncio.create_task(
                                        _do_indicator(
                                            clients[ws_client_key]["websocket"],
                                            indicator_fetcher,
                                            "indicator_update",  # ⟵ message_type
                                            indicator.get("id", ""),
                                            indicator.get("indicator", {}),
                                            indicator.get("inputs", {}),
                                            indicator.get("dataMap", {}),
                                            None,  # range
                                            1,  # count
                                        )
                                    )

            elif message["action"] == "history":
                if message["ws_client"] in clients:
                    new_klines = message["new_klines"]
                    downloaded = len(new_klines)

                    cache_key = (
                        message["source"],
                        message["name"],
                        message["interval"],
                    )
                    cached_data = historical_data_cache.get(
                        cache_key,
                        {
                            "cached_df": pd.DataFrame(),
                            "last_fetched_time": datetime.now(timezone.utc),
                        },
                    )

                    with lock:
                        merge_data(
                            message["source"],
                            message["name"],
                            message["interval"],
                            cached_data,
                            new_klines,
                        )

                    cached_data = historical_data_cache.get(cache_key)

                    required_start_time = message["range"][0]
                    required_end_time = message["range"][1]

                    if message["end"] == "now UTC":
                        data_to_return = get_last_n_items(cached_data, message["count"])
                    else:
                        data_to_return = filter_data(
                            cached_data, required_start_time, required_end_time
                        )
                        logging.info(
                            f"historical data downloaded {downloaded} returned {len(data_to_return)}"
                        )

                    if message["ws_client"] in clients:
                        m = json.dumps(
                            {
                                "type": message["message_type"],
                                "source": message["source"],
                                "name": message["name"],
                                "interval": message["interval"],
                                "metadata": message["metadata"],
                                "data": data_to_return,
                            }
                        )
                        await safe_send_message(
                            clients[message["ws_client"]]["websocket"], m
                        )

            elif message["action"] == "update_in_cache":
                update_in_cache(*message["args"])

            else:
                logging.info(f"Unknown action: {message['action']}")

            if (
                "future_key" in message
                and message["future_key"] in futures
                and not futures[message["future_key"]].done()
            ):
                futures[message["future_key"]].set_result(None)

        except Empty:
            continue
        except Exception as e:
            logging.error(f"Error in handle_message_from_provider(): {e} {message}")


async def _do_optimize_indicator_params(
    ws: WebSocket,
    fetcher: BlockingFetcher,
    strategy: str,
    settings: StrategySettings,
    source: str,
    name: str,
    interval: str,
    indicator: IndicatorDef,
    data_map: DataMap,
    history: int,
    data_provider_config: DataProviderConfig,
) -> None:
    result = await fetcher.fetch(
        optimize_indicator_params,
        (
            strategy,
            settings,
            source,
            name,
            interval,
            indicator,
            data_map,
            history,
            data_provider_config,
        ),
    )
    await safe_send_message(ws, result)


def optimize_indicator_params(
    strategy: str,
    settings: StrategySettings,
    source: str,
    name: str,
    interval: str,
    indicator: IndicatorDef,
    data_map: DataMap,
    history: int,
    data_provider_config: DataProviderConfig,
) -> str:
    best_fitness, inputs = ga_calculate(
        strategy,
        settings,
        source,
        name,
        interval,
        indicator,
        data_map,
        history,
        data_provider_config["full_url"],
    )
    message = json.dumps(
        {
            "type": "indicator_inputs",
            "indicator": indicator,
            "data_map": data_map,
            "best_fitness": best_fitness,
            "inputs": inputs,
        }
    )
    return message
