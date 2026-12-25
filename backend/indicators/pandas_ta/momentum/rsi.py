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

from indicators.data.indicator import Indicator


class RSI(Indicator):

    id = "indicators.pandas_ta.momentum.rsi.RSI"
    name = "Relative Strength Index (RSI)"
    categories = ["Momentum"]

    optimization_strategies = [
        {
            "strategy": "oscillator",
            "title": "Oscillator; LONG/BUY < oversold, SHORT/SELL > overbought",
            "settings": {
                "output": "RSI",
                "oversold": 30,
                "overbought": 70,
                "max_drawdown_atr": 1,
                "max_drawdown_atr_length": 24,
            },
        }
    ]

    columns = ["close"]

    inputs = [
        {"name": "length", "space": list(range(5, 20)), "default": [14]},
        {"name": "scalar", "space": list(range(50, 150)), "default": [100]},
        {"name": "drift", "space": list(range(1, 10)), "default": [1]},
    ]

    outputs = [{"name": "RSI", "y_axis": "rsi"}]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], length: str | int | float, scalar: str | int | float, drift: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = ["Date"] + self.columns
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.rsi(
            length=int(length),
            scalar=float(scalar),
            drift=int(drift),
            cumulative=True,
            append=True,
        )
        out_name = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [[[r["Date"], r[out_name]] for r in df.to_dict(orient="records")]]
