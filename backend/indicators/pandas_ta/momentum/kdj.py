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


class KDJ(Indicator):
    name = "KDJ"
    categories = ["Momentum"]

    columns = ["high", "low", "close"]

    inputs = [
        {"name": "length", "space": list(range(5, 15)), "default": [9]},
        {"name": "signal", "space": list(range(0, 10)), "default": [3]},
    ]

    outputs = [
        {
            "name": "KDJ K",
            "y_axis": "kdj",
        },
        {
            "name": "KDJ D",
            "y_axis": "kdj",
        },
        {
            "name": "KDJ J",
            "y_axis": "kdj",
        },
    ]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], length: str | int | float, signal: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = ["Date"] + self.columns
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.kdj(length=int(length), signal=int(signal), cumulative=True, append=True)
        kdj_k = df.columns[-3]
        kdj_d = df.columns[-2]
        kdj_j = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [
            [[r["Date"], r[kdj_k]] for r in df.to_dict(orient="records")],
            [[r["Date"], r[kdj_d]] for r in df.to_dict(orient="records")],
            [[r["Date"], r[kdj_j]] for r in df.to_dict(orient="records")],
        ]
