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


class EBSW(Indicator):

    name = "Even Better SineWave (EBSW)"
    categories = ["Volatility"]

    columns = ["close"]

    inputs = [
        {"name": "length", "space": list(range(39, 300)), "default": [40]},
        {"name": "bars", "space": list(range(1, 300)), "default": [10]},
    ]

    outputs = [
        {
            "name": "Even Better SineWave (EBSW)",
            "y_axis": "ebsw",
        }
    ]

    def calc(self, data: np.ndarray[tuple[int, ...], np.dtype[np.generic]], length: str | int | float, bars: str | int | float) -> list[list[list[str | float]]]:

        df = pd.DataFrame(data)
        df.columns = [
            "Date"
        ] + self.columns  # ['Date', 'Open', 'High', 'Low', 'Close', 'Volume']
        df.set_index(pd.DatetimeIndex(df["Date"]), inplace=True)
        df[df.columns.difference(["Date"])] = (
            df[df.columns.difference(["Date"])]
            .apply(pd.to_numeric, errors="coerce")
            .astype(np.float64)
        )
        df.ta.ebsw(length=int(length), bars=int(bars), cumulative=True, append=True)
        out_name = df.columns[-1]
        df.dropna()
        # help(df.ta)

        return [[[r["Date"], r[out_name]] for r in df.to_dict(orient="records")]]
