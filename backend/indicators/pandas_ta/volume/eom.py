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


class EOM(Indicator):
    name = "Ease of Movement (EOM)"
    categories = ["Volume"]

    columns = ["high", "low", "close", "volume"]

    inputs = [
        {"name": "length", "space": list(range(1, 300)), "default": [14]},
        {
            "name": "divisor",
            "space": list(range(90000000, 110000000, 100000)),
            "default": [100000000],
        },
        {"name": "drift", "space": list(range(1, 10)), "default": [1]},
    ]

    outputs = [
        {
            "name": "Ease of Movement (EOM)",
            "y_axis": "eom",
        }
    ]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], length: str | int | float, divisor: str | int | float, drift: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = ["Date"] + self.columns
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.eom(
            length=int(length),
            divisor=int(divisor),
            drift=int(drift),
            cumulative=True,
            append=True,
        )
        out_name = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [[[r["Date"], r[out_name]] for r in df.to_dict(orient="records")]]
