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

import pandas as pd
import pandas_ta_classic as ta
import numpy as np
import httpx2
import random
from datetime import datetime, timedelta

from indicators.data.indicator import Indicator


class XPROB(Indicator):
    name = "Extrema probabilities (XPROB)"
    categories = ["Statistics"]

    columns = ["open", "high", "low", "close", "volume"]
    update_on = "close"

    inputs = []
    outputs = [
        {"name": "Extrema", "y_axis": "price", "multi": True, "render": {"width": 5}},
        {"name": "Regimes", "y_axis": "price", "multi": True, "render": {"width": 2}},
        # {
        #     "name": "Fib levels",
        #     "y_axis": "price",
        #     "multi": True,
        #     "render": {"color": "#666666"},
        # },
        # {
        #     "name": "Probability",
        #     "y_axis": "xprob",
        #     "render": {"color": "#0bb4ff"},
        # },
        # {"name": "High probable", "y_axis": "xprob", "render": {
        #     "color": "#999",
        #     "legend": ""
        # }},
        # {"name": "Low probable", "y_axis": "xprob", "render": {
        #     "color": "#999",
        #     "legend": ""
        # }},
    ]

    def _jsonify(self, obj):
        if isinstance(obj, np.ndarray):
            return obj.tolist()
        if isinstance(obj, np.generic):
            return obj.item()
        if isinstance(obj, dict):
            return {k: self._jsonify(v) for k, v in obj.items()}
        if isinstance(obj, (list, tuple)):
            return [self._jsonify(v) for v in obj]
        return obj

    def calc(self, data):

        minimum = 2000
        maximum = 10000
        # debug
        # minimum = 5100
        # maximum = 5400

        if len(data) > maximum:
            data = data[-maximum:]

        detected_interval = self.get_interval_from_ohlc_data(data)
        if detected_interval != "15m":
            raise ValueError(f"Interval must be 15m, got {detected_interval}.")

        if len(data) < minimum:
            raise ValueError(f"Required 2000 data points, got {len(data)}.")

        headers = {"X-API-Key": "rjiKYM3VNBI9REZNGOyR1kfiPX3QfrjP"}
        url = "http://10.8.0.2:8011/api/xprob"
        try:
            with httpx2.Client(timeout=httpx2.Timeout(60 * 30)) as client:
                resp = client.post(url, json=self._jsonify(data), headers=headers)
            resp.raise_for_status()
            resp = resp.json()
        except httpx2.HTTPError as exc:
            raise RuntimeError(f"Network / server error: {exc}") from exc

        sr = resp["sr"]
        regimes = resp["regimes"]
        # fib = resp["fib"]
        # probs = resp["probs"]
        signals = resp["signals"]

        return [
            sr,
            regimes,
            # probs
        ], signals
