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

type IntervalSelectCallback = (interval: string) => void;

interface IconProvider {
  getIcon(name: string): string;
}

interface ChartLike {
  // Present for parity with the previous dynamic handler; currently unused.
  [key: string]: unknown;
}

/** A vertical picker listing the available data intervals (e.g. "1h"). */
export class IntervalPicker {
  private intervals: string[];
  private targetElement: HTMLElement;
  private onIntervalSelect: IntervalSelectCallback;
  private domHandler: { icon: IconProvider; chart?: ChartLike };
  private container!: HTMLElement;

  constructor(
    intervals: string[] | undefined,
    targetElement: HTMLElement,
    onIntervalSelect: IntervalSelectCallback,
    domHandler: { icon: IconProvider; chart?: ChartLike },
  ) {
    this.intervals = intervals?.length ? intervals : [
      "1m",
      "3m",
      "5m",
      "15m",
      "30m",
      "1h",
      "2h",
      "4h",
      "6h",
      "8h",
      "12h",
      "1d",
      "1w",
      "1M",
    ];
    this.targetElement = targetElement;
    this.onIntervalSelect = onIntervalSelect;
    this.domHandler = domHandler;
    this.createIntervalPicker();
  }

  private createIntervalPicker(): void {
    this.container = document.createElement("div");
    this.container.className = "interval-picker";
    this.container.style.position = "absolute";
    this.container.style.display = "flex";
    this.container.style.flexDirection = "column";
    this.container.style.height = "auto";

    const back = document.createElement("div");
    back.className = "icon";
    back.style.cursor = "pointer";
    back.style.display = "flex";
    back.style.alignItems = "center";
    back.style.justifyContent = "center";
    back.innerHTML = this.domHandler.icon.getIcon("back");
    back.addEventListener("click", () => this.closePicker());
    this.container.appendChild(back);

    for (const interval of this.intervals) {
      const intervalRect = document.createElement("div");
      intervalRect.className = "icon";
      intervalRect.style.cursor = "pointer";
      intervalRect.style.display = "flex";
      intervalRect.style.alignItems = "center";
      intervalRect.style.justifyContent = "center";
      intervalRect.innerText = interval;

      intervalRect.addEventListener("click", () => {
        this.onIntervalSelect(interval);
        this.closePicker();
      });

      this.container.appendChild(intervalRect);
    }

    this.targetElement.appendChild(this.container);
  }

  closePicker(): void {
    this.container.parentElement?.removeChild(this.container);
  }
}
