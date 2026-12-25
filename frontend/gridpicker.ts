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

type GridSelectCallback = (grid: string) => void;

interface IconProvider {
  getIcon(name: string): string;
}

/** A vertical picker listing the available grid layouts (e.g. "2x2"). */
export class GridPicker {
  private grids: string[];
  private targetElement: HTMLElement;
  private onGridSelect: GridSelectCallback;
  private domHandler: { icon: IconProvider };
  private container!: HTMLElement;

  constructor(
    grids: string[] | undefined,
    targetElement: HTMLElement,
    onGridSelect: GridSelectCallback,
    domHandler: { icon: IconProvider },
  ) {
    this.grids = grids?.length ? grids : [
      "1x1",
      "1x2",
      "1x3",
      "2x1",
      "2x2",
      "2x3",
      "3x1",
      "3x2",
      "3x3",
    ];
    this.targetElement = targetElement;
    this.onGridSelect = onGridSelect;
    this.domHandler = domHandler;
    this.createGridicker();
  }

  private createGridicker(): void {
    this.container = document.createElement("div");
    this.container.className = "grid-picker";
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

    for (const grid of this.grids) {
      const rect = document.createElement("div");
      rect.className = "icon";
      rect.style.cursor = "pointer";
      rect.style.display = "flex";
      rect.style.alignItems = "center";
      rect.style.justifyContent = "center";
      rect.innerText = grid;

      rect.addEventListener("click", () => {
        this.onGridSelect(grid);
        this.closePicker();
      });

      this.container.appendChild(rect);
    }

    this.targetElement.appendChild(this.container);
  }

  closePicker(): void {
    this.container.parentElement?.removeChild(this.container);
  }
}
