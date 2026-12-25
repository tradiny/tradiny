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


class TOSSTDEVALL(Indicator):
    disabled = True  # TODO

    name = "TD Ameritrade" "s Think or Swim Standard Deviation All"
    categories = ["Statistics"]
    stds = [[1, 2, 3], [1, 2, 4]]  # TODO: random list ?

    columns = ["close"]

    inputs = [
        {"name": "length", "space": list(range(1, 300)), "default": [30]},
        {"name": "stds", "space": list(range(0, len(stds))), "default": [0]},
    ]
    # TODO: Central LR, Pairs of Lower and Upper LR Lines based on mulitples of the standard deviation. Default: returns 7 columns.
    outputs = [
        {
            "name": "TD Ameritrade" "s Think or Swim Standard Deviation All",
            "y_axis": "price",
        }
    ]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], length: str | int | float, stds: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = ["Date"] + self.columns
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.tos_stdevall(
            length=int(length),
            stds=TOSSTDEVALL.stds[int(stds)],
            cumulative=True,
            append=True,
        )
        out_name = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [[[r["Date"], r[out_name]] for r in df.to_dict(orient="records")]]
