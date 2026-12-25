/*
 * This software is licensed under a dual-license model:
 * 1. Under the Affero General Public License (AGPL) for open-source use.
 * 2. With additional terms tailored to individual users (e.g., traders and investors):
 *
 *    - Individual users may use this software for personal profit (e.g., trading/investing)
 *      without releasing proprietary strategies.
 *
 *    - Redistribution, public tools, or commercial use require compliance with AGPL
 *      or a commercial license. Contact: license@tradiny.com
 *
 * For full details, see the LICENSE.md file in the root directory of this project.
 */

import "./static/chart.css";
import "./static/renderer.css";
import "./static/dark.css";
import "./static/large.css";
import "./static/small.css";

import TradinyChart from "./chart/index";

declare global {
  interface Window {
    TradinyChart: typeof TradinyChart;
  }
}

window.TradinyChart = TradinyChart;

export default TradinyChart;
