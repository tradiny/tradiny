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


class ENTROPY(Indicator):
    name = "Entropy (ENTP)"
    categories = ["Statistics"]

    columns = ["close"]

    inputs = [
        {"name": "length", "space": list(range(1, 300)), "default": [10]},
        {"name": "base", "space": [x * 0.5 for x in range(1, 25)], "default": [2.0]},
    ]

    outputs = [
        {
            "name": "Entropy (ENTP)",
            "y_axis": "entropy",
        }
    ]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], length: str | int | float, base: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = ["Date"] + self.columns
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.entropy(
            length=int(length), base=float(base), cumulative=True, append=True
        )
        out_name = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [[[r["Date"], r[out_name]] for r in df.to_dict(orient="records")]]
