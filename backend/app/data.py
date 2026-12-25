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

from typing import Any

import pandas as pd
from datetime import datetime, timedelta, timezone

from app_types import CachedData, Datapoint

from .globals import lock, historical_data_cache


def update_in_cache(
    source: str, name: str, interval: str, data: list[Datapoint]
) -> None:
    cache_key = (source, name, interval)
    cached_data = historical_data_cache.get(cache_key, None)
    if cached_data:
        with lock:
            merge_data(source, name, interval, cached_data, data)


def merge_data(
    source: str,
    name: str,
    interval: str,
    cached_data: CachedData,
    new_klines: list[Datapoint],
) -> None:
    if len(new_klines) == 0:
        return  # nothing to update

    cache_key = (source, name, interval)

    new_df = pd.DataFrame(new_klines)
    new_df.columns = list(new_klines[0].keys())
    new_df.date = pd.to_datetime(new_df.date)
    new_df = new_df.set_index("date")

    # Load cached data into a DataFrame, or create an empty DataFrame if cached_df is not present
    # The "not in" check is a runtime guard: cached_data is a cross-process
    # Manager proxy and legacy cache entries written before cached_df existed
    # can lack the key.
    if "cached_df" not in cached_data or cached_data["cached_df"].empty:  # ty: ignore[redundant-condition-strict]
        cached_df = pd.DataFrame()
    else:
        cached_df = cached_data["cached_df"]

    # Single kline update check
    if len(new_klines) == 1:
        if not cached_df.empty and cached_df.index[-1] == new_df.index[-1]:
            cached_df.iloc[-1] = new_df.iloc[-1]
            cached_data["cached_df"] = cached_df

            historical_data_cache[cache_key] = cached_data
            return

    # Concatenate cached_df and new_df and then drop duplicates, keeping the latest entry
    merged_df = pd.concat([cached_df, new_df])
    merged_df = merged_df[~merged_df.index.duplicated(keep="last")]
    merged_df.sort_index(inplace=True)

    # Update the cached data with the merged DataFrame
    if cache_key not in historical_data_cache:
        cached_data = {
            "cached_df": pd.DataFrame(),
            "last_fetched_time": datetime.now(timezone.utc),
        }

    cached_data["cached_df"] = merged_df
    historical_data_cache[cache_key] = cached_data
