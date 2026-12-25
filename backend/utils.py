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

import socket
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, cast

import pandas as pd

from app_types import BarRecord, CachedData


def find_free_port(host: str, start_port: int = 8000) -> int:
    port = start_port
    while True:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            if sock.connect_ex((host, port)) != 0:
                return port
            port += 1


def get_private_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    private_ip = "127.0.0.1"  # Fallback to localhost in case of error.
    try:
        # Connect to an external server, here Google DNS, just to determine the network interface.
        s.connect(("8.8.8.8", 80))
        # typeshed types getsockname() as Any, so cast the IP tuple element.
        private_ip = cast(str, s.getsockname()[0])
    except Exception:
        pass
    finally:
        s.close()
    return private_ip


# Get the base path, works for both bundled and non-bundled modes
def resource_path(relative_path: str | Path) -> Path:
    # PyInstaller creates a temp folder and stores path in _MEIPASS
    base_path = getattr(sys, "_MEIPASS", Path("."))
    return Path(base_path).joinpath(relative_path)


def determine_data_needs(
    cached_data: CachedData | None, start_time: datetime, end_time: datetime
) -> tuple[datetime | None, datetime | None]:
    # Convert start_time and end_time to datetime objects
    if isinstance(start_time, str):
        start_time = pd.to_datetime(start_time).replace(tzinfo=timezone.utc)
    if isinstance(end_time, str):
        end_time = pd.to_datetime(end_time).replace(tzinfo=timezone.utc)

    # If cached_df is empty, return the full range
    if cached_data is None or cached_data["cached_df"].empty:
        return start_time, end_time

    # Extract the first and last dates from the cached DataFrame
    cached_df = cached_data["cached_df"]
    first_cached = cached_df.index.min().replace(tzinfo=timezone.utc)
    last_cached = cached_df.index.max().replace(tzinfo=timezone.utc)

    # Determine the data needs
    start_needed = start_time if start_time < first_cached else None
    end_needed = end_time if end_time > last_cached else None

    return start_needed, end_needed


def get_last_n_items(cached_data: CachedData | None, n: int) -> list[BarRecord]:
    # Ensure 'cached_df' exists in cached_data and is not empty
    if cached_data is None or cached_data["cached_df"].empty:
        return []

    # Get the last n items from the DataFrame
    last_n_df = cached_data["cached_df"].tail(n).copy()

    # Convert the index back to a column and convert dates to strings
    last_n_df = last_n_df.reset_index()
    if "date" in last_n_df.columns and pd.api.types.is_datetime64_any_dtype(
        last_n_df["date"]
    ):
        last_n_df["date"] = last_n_df["date"].dt.strftime("%Y-%m-%d %H:%M:%S")

    # Convert the DataFrame to a list of dictionaries
    data_to_return = last_n_df.to_dict("records")

    return cast(list[BarRecord], data_to_return)


def filter_data(
    cached_data: CachedData | None,
    required_start_time: str | datetime,
    required_end_time: str | datetime,
) -> list[BarRecord]:
    # Ensure 'cached_df' exists in cached_data
    if cached_data is None or cached_data["cached_df"].empty:
        return []

    # Convert start and end times to datetime
    required_start_time = pd.to_datetime(required_start_time)
    required_end_time = pd.to_datetime(required_end_time)

    if required_start_time.tzinfo is not None:
        required_start_time = required_start_time.tz_convert(None)
    if required_end_time.tzinfo is not None:
        required_end_time = required_end_time.tz_convert(None)

    # Filter cached_df within the required time range
    filtered_df = (
        cached_data["cached_df"].loc[required_start_time:required_end_time].copy()
    )

    # Convert the index back to a column and convert dates to strings
    filtered_df = filtered_df.reset_index()
    filtered_df["date"] = filtered_df["date"].dt.strftime("%Y-%m-%d %H:%M:%S")

    # Convert the DataFrame to a list of dictionaries
    data_to_return = filtered_df.to_dict("records")

    return cast(list[BarRecord], data_to_return)


def filter_df(
    df: pd.DataFrame,
    required_start_time: str | datetime,
    required_end_time: str | datetime,
) -> pd.DataFrame:
    # Convert start and end times to datetime
    required_start_time = pd.to_datetime(required_start_time)
    required_end_time = pd.to_datetime(required_end_time)

    if required_start_time.tzinfo is not None:
        required_start_time = required_start_time.tz_convert(None)
    if required_end_time.tzinfo is not None:
        required_end_time = required_end_time.tz_convert(None)

    # Filter cached_df within the required time range
    filtered_df = cast(pd.DataFrame, df.loc[required_start_time:required_end_time].copy())

    # Convert the index back to a column and convert dates to strings
    filtered_df = filtered_df.reset_index()
    filtered_df["date"] = filtered_df["date"].dt.strftime("%Y-%m-%d %H:%M:%S")

    return filtered_df


def get_interval_duration(interval: str) -> int:
    # Return the duration in minutes for a given interval
    interval_to_minutes = {
        "1m": 1,
        "3m": 3,
        "5m": 5,
        "15m": 15,
        "30m": 30,
        "1h": 60,
        "2h": 120,
        "4h": 240,
        "6h": 360,
        "8h": 480,
        "12h": 720,
        "1d": 1440,
        "1w": 10080,
        "1M": 43800,
    }
    return interval_to_minutes.get(interval, 0)


def get_lookback_period(
    interval: str, from_time: datetime | None = None, count: int = 300
) -> datetime:
    # datetime.utcnow() is deprecated on 3.15 and returns a naive datetime;
    # every caller passes a tz-aware value anyway, so default to UTC-aware.
    if from_time is None:
        from_time = datetime.now(timezone.utc)
    # Mapping interval names to their total minutes
    interval_to_minutes = {
        "1m": 1,
        "3m": 3,
        "5m": 5,
        "15m": 15,
        "30m": 30,
        "1h": 60,
        "2h": 120,
        "4h": 240,
        "6h": 360,
        "8h": 480,
        "12h": 720,
        "1d": 1440,
        "1w": 10080,
        "1M": 43800,  # Approximate average month in minutes (30.44 days)
    }

    minutes = interval_to_minutes.get(interval)
    if minutes is None:
        raise ValueError("Unsupported interval")

    total_minutes = minutes * count
    look_back = timedelta(minutes=total_minutes)
    start_time = from_time - look_back
    return start_time  # Format the datetime to string


def get_current_date(interval: str) -> str:
    intervals = {
        "1m": 1,
        "3m": 3,
        "5m": 5,
        "15m": 15,
        "30m": 30,
        "1h": 60,
        "2h": 120,
        "4h": 240,
        "6h": 360,
        "8h": 480,
        "12h": 720,
        "1d": 1440,
        "1w": 10080,
        "1M": 43800,
    }

    now = datetime.now(timezone.utc)

    if interval not in intervals:
        raise ValueError(
            f"Interval {interval} is not recognized. Please use one of {list(intervals.keys())}"
        )

    minutes = intervals[interval]

    if interval == "1M":  # Special case for monthly interval
        start_of_month = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        return start_of_month.strftime("%Y-%m-%d %H:%M:%S")

    if interval == "1w":  # Special case for weekly interval
        start_of_week = now - timedelta(days=now.weekday())
        start_of_week = start_of_week.replace(hour=0, minute=0, second=0, microsecond=0)
        return start_of_week.strftime("%Y-%m-%d %H:%M:%S")

    # For all other intervals
    delta = timedelta(minutes=minutes)
    current_candle_start = (
        now - (now - datetime.min.replace(tzinfo=timezone.utc)) % delta
    )
    return current_candle_start.strftime("%Y-%m-%d %H:%M:%S")


def generate_method_key(
    method_name: str, *args: object, **kwargs: object
) -> str:
    # Convert positional arguments to strings
    args_str = "_".join(str(arg) for arg in args)

    # Convert keyword arguments to strings, sorted by key for consistency
    kwargs_str = "_".join(f"{key}={value}" for key, value in sorted(kwargs.items()))

    # Combine method name, args, and kwargs strings to form the method key
    if args_str and kwargs_str:
        method_key = f"{method_name}_{args_str}_{kwargs_str}"
    elif args_str:
        method_key = f"{method_name}_{args_str}"
    else:
        method_key = f"{method_name}_{kwargs_str}"

    return method_key
