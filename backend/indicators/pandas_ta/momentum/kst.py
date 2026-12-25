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


class KST(Indicator):
    name = "Know Sure Thing (KST)"
    categories = ["Momentum"]

    columns = ["close"]

    inputs = [
        {"name": "roc1", "space": list(range(1, 50)), "default": [10]},
        {"name": "roc2", "space": list(range(1, 50)), "default": [15]},
        {"name": "roc3", "space": list(range(1, 50)), "default": [20]},
        {"name": "roc4", "space": list(range(1, 50)), "default": [30]},
        {"name": "sma1", "space": list(range(1, 50)), "default": [10]},
        {"name": "sma2", "space": list(range(1, 50)), "default": [10]},
        {"name": "sma3", "space": list(range(1, 50)), "default": [10]},
        {"name": "sma4", "space": list(range(1, 50)), "default": [15]},
        {"name": "signal", "space": list(range(1, 20)), "default": [9]},
    ]

    outputs = [
        {
            "name": "Know Sure Thing",
            "y_axis": "kst",
        },
        {
            "name": "Know Sure Thing signal",
            "y_axis": "kst",
        },
    ]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], roc1: str | int | float, roc2: str | int | float, roc3: str | int | float, roc4: str | int | float, sma1: str | int | float, sma2: str | int | float, sma3: str | int | float, sma4: str | int | float, signal: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = ["Date"] + self.columns
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.kst(
            roc1=int(roc1),
            roc2=int(roc2),
            roc3=int(roc3),
            roc4=int(roc4),
            sma1=int(sma1),
            sma2=int(sma2),
            sma3=int(sma3),
            sma4=int(sma4),
            signal=int(signal),
            cumulative=True,
            append=True,
        )
        kst = df.columns[-2]
        kst_s = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [
            [[r["Date"], r[kst]] for r in df.to_dict(orient="records")],
            [[r["Date"], r[kst_s]] for r in df.to_dict(orient="records")],
        ]
