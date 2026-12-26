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

from dotenv import load_dotenv
import os

load_dotenv()

# Metadata for configuration variables: (name, default, description)
CONFIG_FIELDS: list[tuple[str, str, str]] = [
    ("HOST", "0.0.0.0", "Server host address"),
    ("PORT", "8000", "Server port number"),
    ("DB", "db.sqlite3", "Database file or URI"),
    ("VAPID_KEY_PATH", "private_key.pem", "Path to VAPID private key"),
    ("CSV_FOLDER_PATH", "", "Path to CSV folder data source"),
    ("CSV_DATE_COLUMN", "timestamp", "CSV column name for date"),
    ("CSV_DATE_COLUMN_FORMATTER", "ISO-8601", "Formatter for date column"),
    (
        "BINANCE_API_KEY",
        "",
        'API key for Binance (if you don\'t have API key, use "test" to enable)',
    ),
    ("BINANCE_API_SECRET", "", "API secret for Binance"),
    ("POLYGON_IO_API_KEY", "", "API key for Polygon.io"),
    (
        "POLYGON_MARKETS",
        "options,indices,fx,stocks",
        "Markets for Polygon.io (CSV format)",
    ),
    ("OPENAI_API_KEY", "", "API key for OpenAI"),
    ("OPENAI_MODEL", "gpt-6-luna", "Chat model used for AI prompts"),
    (
        "SMTP_EMAIL_FROM",
        "",
        "Your email address for sending notifications (leave empty to disable)",
    ),
    (
        "SMTP_EMAIL_TO",
        "",
        "Recipient's email address (use the same address as SMTP_EMAIL_FROM for instant alerts)",
    ),
    ("SMTP_PASSWORD", "", "Email password (in the case of Gmail, use App Password)"),
    ("SMTP_HOST", "smtp.gmail.com", "SMTP SSL hostname"),
    ("SMTP_PORT", "465", "SMTP SSL port"),
    (
        "RELEASE_HISTORICAL_CACHE_MINUTES",
        str(60 * 24),
        "Duration in minutes to retain the cache when not accessed by any user",
    ),
    ("ALERT_WORKERS", "16", "Number of dedicated alert worker threads"),
    # Indicator computation is CPU-bound (pandas/pandas_ta) and offloaded to a
    # process pool. Two concurrent full-book scans each compute an indicator per
    # candidate; 5 workers made them queue behind each other, so size it for
    # several concurrent scans. (The shared indicator cache is what dedupes the
    # redundant work across concurrent scans — see app/handlers.py.)
    ("INDICATOR_WORKERS", "16", "Number of dedicated indicator worker threads"),
    (
        "INDICATOR_CACHE_SIZE",
        "4000",
        "Max cached indicator results kept per worker process (0 disables)",
    ),
    (
        "INDICATOR_CACHE_TTL_SECONDS",
        str(60 * 20),
        "Seconds an indicator result stays valid in a worker's local cache",
    ),
    ("SCANNER_WORKERS", "10", "Number of dedicated scanner worker threads"),
    (
        "MAX_CONCURRENT_SCANS_PER_IP",
        "2",
        "Max scans running at once per IP (extra scans are rejected, not queued)",
    ),
    ("MAX_SCANS_PER_IP_PER_HOUR", "60", "Max scans started per IP per hour"),
    (
        "MAX_SCAN_CANDIDATES",
        "2000",
        "Max candidates a single scan will evaluate (0 = unlimited)",
    ),
    (
        "SCAN_QUEUE_SIZE",
        "100",
        "Max queued scan tasks per worker pool (0 = unbounded)",
    ),
    (
        "SCAN_BATCH_SIZE",
        "2",
        "Candidates fetched per websocket connection during a scan "
        "(1 = one connection per candidate, the historical behaviour)",
    ),
    ("MAX_REQUESTS_PER_IP_PER_HOUR", "100", "Max requests per hour per IP"),
    (
        "MAX_SIMULTANEOUS_CONNECTIONS_PER_IP",
        "50",
        "Max simultaneous connections per IP",
    ),
    ("MAX_DATA_REQUESTS_PER_IP_PER_HOUR", "300", "Max data requests per IP per hour"),
    (
        "MAX_OPENAI_REQUESTS_PER_IP_PER_HOUR",
        "100",
        "Max OpenAI requests per IP per hour",
    ),
    ("EXPIRE_ALERT_IN_MINUTES", str(60 * 24), "Expire alerts after minutes"),
    ("MAX_ALERTS_PER_IP_PER_DAY", "10", "Max alerts per IP per day"),
    (
        "WHITELIST_IP",
        "127.0.0.1",
        "Whitelisted IPs (no limitations apply for these IPs, CSV format)",
    ),
]


class Config:
    # All configuration values are loaded from the environment by
    # update_config_vars() below. They are declared here so type checkers see
    # them; the values are overwritten at import time and on every .env reload.
    HOST: str
    PORT: str
    DB: str
    VAPID_KEY_PATH: str
    CSV_FOLDER_PATH: str
    CSV_DATE_COLUMN: str
    CSV_DATE_COLUMN_FORMATTER: str
    BINANCE_API_KEY: str
    BINANCE_API_SECRET: str
    POLYGON_IO_API_KEY: str
    POLYGON_MARKETS: str
    OPENAI_API_KEY: str
    OPENAI_MODEL: str
    SMTP_EMAIL_FROM: str
    SMTP_EMAIL_TO: str
    SMTP_PASSWORD: str
    SMTP_HOST: str
    SMTP_PORT: str
    RELEASE_HISTORICAL_CACHE_MINUTES: str
    ALERT_WORKERS: str
    INDICATOR_WORKERS: str
    INDICATOR_CACHE_SIZE: str
    INDICATOR_CACHE_TTL_SECONDS: str
    SCANNER_WORKERS: str
    MAX_CONCURRENT_SCANS_PER_IP: str
    MAX_SCANS_PER_IP_PER_HOUR: str
    MAX_SCAN_CANDIDATES: str
    SCAN_QUEUE_SIZE: str
    SCAN_BATCH_SIZE: str
    MAX_REQUESTS_PER_IP_PER_HOUR: str
    MAX_SIMULTANEOUS_CONNECTIONS_PER_IP: str
    MAX_DATA_REQUESTS_PER_IP_PER_HOUR: str
    MAX_OPENAI_REQUESTS_PER_IP_PER_HOUR: str
    EXPIRE_ALERT_IN_MINUTES: str
    MAX_ALERTS_PER_IP_PER_DAY: str
    WHITELIST_IP: str


def update_config_vars() -> None:
    global Config

    # Reflect the most recent .env changes
    load_dotenv(override=True)

    # Dynamically add attributes to the Config class
    for field_name, default, _ in CONFIG_FIELDS:
        # Use setattr to add attributes to the Config class with loaded environment values
        setattr(Config, field_name, os.getenv(field_name, default))


update_config_vars()
