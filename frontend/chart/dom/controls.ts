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

import * as d3 from "d3";
import type { BaseType } from "d3-selection";
import { Renderer } from "../../renderer.js";
import { PopupWindow } from "../../window.js";
import { GridPicker } from "../../gridpicker.js";
import { IntervalPicker } from "../../intervalpicker.js";
import { ColorPicker } from "../../colorpicker.js";
import { DrawPicker } from "../../drawpicker.js";
import { DOMRuleHandler } from "./rule.js";

import { Utils } from "../utils.js";
import TradinyChart from "../index.js";
import type { ChartContext, PaneRecord } from "../../types/chart";
import type {
  AxisAssignmentMap,
  IndicatorDataMapEntry,
  IndicatorDefinition,
  IndicatorOutput,
  ScaleAssignmentMap,
  YAxesGroup,
} from "../../types/config";
import type {
  DataEntity,
  IndicatorInputsMessage,
  KeyToDataEntry,
  ScanResultMessage,
} from "../../types/backend";

/**
 * One entry of the `dataMap` collected from the popup's `select.data-list`
 * controls: which subscription backs the drawn column.
 */


/**
 * The shape `serializeRules` sends back to the backend when an alert rule set
 * is saved. `null` when validation fails, which the callers treat as "not saved".
 */
interface SerializedRules {
  operators: string[];
  rules: Record<string, unknown>[];
  dataProviderConfig: { data?: Record<string, unknown>[] };
  indicators: Record<string, IndicatorDataMapEntry & { indicator: IndicatorDefinition }>;
  /** Set by `scan()` before the rule set is sent to the backend. */
  search?: string;
  /** Set by `saveAlert()` before the rule set is sent to the backend. */
  message?: string;
  [key: string]: unknown;
}

export class DOMControlsHandler {
  private chart: ChartContext;
  private domHandler: import("../dom.js").DOMHandler;
  private _win: PopupWindow | null = null;

  /**
   * Closes the popup the controls handler owns, if one is open.
   *
   * SaveHandler closes the same window before reloading a chart or grid; the
   * window is private to this class, so the close is exposed through this
   * method rather than reaching across the object boundary.
   */
  closeWindow(): void {
    this._win?.closePopup();
  }
  private _data: DataEntity[] | null | undefined = null;
  private _rows: Record<string, unknown>[] | null = null;
  private _indicators: IndicatorDefinition[] | null = null;
  private _indicator: IndicatorDefinition | undefined = undefined;
  private converastionId: string | null = null;
  private messageId = 0;
  private img: string | null = null;
  private imgDesc: string | null = null;
  private scanning = false;
  private domFilter: DOMRuleHandler | null = null;
  private domAlert: DOMRuleHandler | null = null;

  constructor(domHandler: import("../dom.js").DOMHandler) {
    this.domHandler = domHandler;
    this.chart = domHandler.chart;
  }

  /**
   * `value` of a form control inside the chart container. d3's `.node()` is
   * typed as a DOM-ish union that carries no control properties, so the
   * element type has to be narrowed before the property is readable.
   */
  private _nodeInputValue(selector: string): string {
    const node = this.chart.d3ContainerEl.select(selector).node();
    return node instanceof HTMLInputElement || node instanceof HTMLSelectElement
      ? node.value
      : "";
  }

  settingsWindow(): void {
    new Renderer(this.chart).render(
      "settings",
      {
        self: this.chart,
        theme: localStorage.getItem(TradinyChart.ThemeKey),
      },
      (content) => {
        this._win = new PopupWindow(this.chart.elementId);
        this._win.render(content);
        this.chart.panes.forEach((pane: PaneRecord, i: number) => {
          this.chart.d3ContainerEl
            .select(`.tab-${Utils.toAlphanumeric(pane.name)}-autoscale`)
            .on("change", () => {
              this.chart.yAxes[i][this.chart.firstAxisKey[i]].meta.dynamic =
                !this.chart.yAxes[i][this.chart.firstAxisKey[i]].meta.dynamic;
              this.chart.renderHandler.render([this.chart.R.Y_DOMAIN]);
            });
          this.chart.d3ContainerEl
            .select(`.tab-${Utils.toAlphanumeric(pane.name)}-remove`)
            .on("click", () => {
              if (
                confirm(`Are you sure you want to remove pane ${pane.name}?`)
              ) {
                this.chart.operationsHandler?.removePane(i);
                this._win?.closePopup();
              }
            });
        });
      },
    );
  }

  async promptWindow() {
    this.converastionId = Utils.generateUUID();
    this.messageId = 0;
    // `toImage`/`describe` are chart implementation methods, not part of the
    // ChartContext interface the handlers are typed against.
    const targetChart = this.chart as unknown as TradinyChart;
    this.img = await targetChart.toImage();
    this.imgDesc = await targetChart.describe();

    new Renderer(this.chart).render("prompt", { self: this }, (content) => {
      this._win = new PopupWindow(this.chart.elementId, "auto");
      this._win.render(content);

      const inputEl = this.chart.d3ContainerEl
        .select("textarea.prompt")
        .node() as HTMLTextAreaElement | null;
      inputEl?.focus();

      const that = this;
      inputEl?.addEventListener("keydown", function (this: HTMLTextAreaElement, event: KeyboardEvent) {
        that.promptSubmitOnKeyDown(event);
      });
    });
  }

  promptSubmitOnKeyDown(event: KeyboardEvent): void {
    if (event.keyCode === 13 || event.key === "Enter") {
      this.promptSubmit();
      event.preventDefault();
    }
  }

  promptSubmit(): void {
    const conversationId = this.converastionId;
    if (conversationId === null) {
      return;
    }
    this.chart.d3ContainerEl.select(".conversation").style("display", "block");

    const container = this.chart.d3ContainerEl.select("div.popup-show");
    const containerEl = container.node() as HTMLElement | null;
    const inputEl = this.chart.d3ContainerEl.select("textarea.prompt");
    const promptInput = inputEl.node() as HTMLTextAreaElement | null;
    const prompt = promptInput?.value ?? "";
    if (promptInput) {
      promptInput.value = "";
    }
    const resEl = this.chart.d3ContainerEl.select(`.conversation`);

    this.messageId += 1;

    const promptHtml = document.createElement("div");
    if (this.messageId === 1) {
      const imgElement = document.createElement("img");
      imgElement.src = this.img ?? "";
      imgElement.style.maxWidth = "100%";
      promptHtml.append(imgElement);
    }
    const pElement = document.createElement("div");
    pElement.textContent = prompt;
    promptHtml.append(pElement);

    const userEl = resEl
      .append("div")
      .attr("class", `user user-${this.messageId}`);

    (d3.select(userEl.node()).node() as HTMLElement | null)?.appendChild(promptHtml);

    this.messageId += 1;
    const assistantEl = resEl
      .append("div")
      .attr("class", `assistant assistant-${this.messageId}`)
      .html("Loading...");

    if (containerEl) {
      containerEl.scrollTop = containerEl.scrollHeight; // scroll
    }

    let loading = true;
    let message = "";

    const scrollToBottom = (): void => {
      if (containerEl) {
        containerEl.scrollTop = containerEl.scrollHeight;
      }
    };

    if (this.messageId === 2) {
      this.chart.dataProvider.prompt(
        conversationId,
        this.imgDesc ?? "",
        prompt,
        this.img,
        (data: string) => {
          if (loading) {
            assistantEl.html("");
            loading = false;
          }
          message += data;
          assistantEl.node()!.innerHTML = Utils.markdownToHtml(message);

          if (containerEl) {
            const diff =
              containerEl.scrollTop +
              containerEl.clientHeight -
              containerEl.scrollHeight +
              50;

            if (diff > 0) {
              containerEl.scrollTop = containerEl.scrollHeight;
            }
          }
        },
      );
    } else {
      this.chart.dataProvider.reply(conversationId, prompt, (data: string) => {
        if (loading) {
          assistantEl.html("");
          loading = false;
        }
        message += data;
        assistantEl.node()!.innerHTML = Utils.markdownToHtml(message);

        scrollToBottom();
      });
    }
  }

  downloadCSV(): void {
    if (!this._rows) {
      return;
    }
    Utils.downloadCSV(this._rows);
  }

  scan(): void {
    const search = this._nodeInputValue(".data-search");
    if (!search) {
      alert("All inputs are required!");
      return;
    }
    const scanObj = this.domFilter
      ? this.serializeRules(this.domFilter)
      : null;
    if (scanObj && scanObj.rules.length === 0) {
      alert("Add at least one condition.");
      return;
    }

    new Renderer(this.chart).render(
      "data-search-results",
      { self: this.chart, data: [], loading: true },
      (content) => {
        this.chart.d3ContainerEl
          .select("div.data-search-results")
          .html(content);
      },
    );

    if (scanObj) {
      scanObj.search = search;

      this.toggleFilter(0);
      const data: DataEntity[] = [];
      const rows: Record<string, unknown>[] = [];

      this._win?.onClose(() => {
        this.scanning = false; // disable scanning on selection if there is any
        this.chart.dataProvider.scanStop();
      });

      this.scanning = true;
      this.chart.dataProvider.scan(
        scanObj,
        (progressMessage: string) => {
          const rulesSize = this.chart.d3ContainerEl
            .selectAll(".filter-rules .rule")
            .size();
          if (rulesSize) {
            this.chart.d3ContainerEl
              .select(".scanner > div > span")
              .html(`Filters (${rulesSize}): ${progressMessage}`);
          }
        },
        (d: ScanResultMessage) => {
          if (!this.scanning) {
            return;
          }
          const dbEntry = d.data;
          data.push(dbEntry);
          this._data = data;

          const dataValues = d.data_values;
          let row: Record<string, unknown> = {
            Source: dbEntry.details?.source_label
              ? `${dbEntry.details.source_label} (${dbEntry.details.source})`
              : dbEntry.details?.source,
            Categories: (dbEntry.details?.categories ?? []).join(", "),
            Name: dbEntry.details?.name_label
              ? `${dbEntry.details.name_label} (${dbEntry.details.name})`
              : dbEntry.details?.name,
          };
          row = { ...row, ...dataValues };
          rows.push(row);
          this._rows = rows;

          new Renderer(this.chart).render(
            "data-table",
            {
              self: this.chart,
              rows: rows,
              data,
            },
            (content) => {
              const el = this.chart.d3ContainerEl.select(
                "div.data-search-results",
              );
              if (el) {
                el.html(content);
              }
            },
          );
        },
      );
    }
  }

  toggleFilter(open = 1): void {
    const d3ContainerEl = d3.select("#" + this.chart.elementId);
    const isScannerOpen =
      d3ContainerEl.select(".scanner .open").style("display") !== "none";

    if (open && !isScannerOpen) {
      d3ContainerEl.select(".filter-rules").style("display", "block");
      // d3ContainerEl.select(".data-search-results").style("display", "none");
      d3ContainerEl.select(".scanner .open").style("display", "inline");
      d3ContainerEl.select(".scanner .close").style("display", "none");

      d3ContainerEl.select(".add-filter-button").style("display", "block");
      d3ContainerEl.select(".scan-button").style("display", "block");

      d3ContainerEl
        .select(".tab-data input.data-search")
        .attr("disabled", "disabled");
    } else {
      d3ContainerEl.select(".filter-rules").style("display", "none");
      d3ContainerEl.select(".data-search-results").style("display", "block");
      d3ContainerEl.select(".scanner .open").style("display", "none");
      d3ContainerEl.select(".scanner .close").style("display", "inline");

      d3ContainerEl.select(".add-filter-button").style("display", "none");
      // d3ContainerEl.select(".scan-button").style("display", "none");

      d3ContainerEl
        .select(".tab-data input.data-search")
        .attr("disabled", null);
    }

    this.addFilterRule(1);
  }

  addFilterRule(init = 0): void {
    const rulesEl = this.chart.d3ContainerEl.select(".filter-rules");
    let rulesSize = rulesEl.selectAll("*").size();
    if (init && rulesSize) {
      return;
    }

    if (!this.domFilter || init) {
      this.domFilter = new DOMRuleHandler(this.chart, ".filter-rules");
      this.domFilter.hideSource = true;
      this.domFilter.hideName = true;
    }

    rulesSize = rulesEl.selectAll("*").size();
    if (rulesSize) {
      this.domFilter.createOperator(rulesEl);
    }
    this.domFilter.initialize(rulesEl);
  }

  addWindow(
    render = ["grids", "charts", "data", "indicators"],
    closeDisabled = false,
  ) {
    const grids = this.chart.saveHandler.getGrids();
    const charts = this.chart.saveHandler.getCharts();
    const d3ContainerEl = d3.select("#" + this.chart.elementId); // need to have its own reference, because it might be not initialized yet
    const frequentlyUsed = this.getFrequentlyUsed();

    let activeTab = "data";
    if (render.includes("charts") && Object.keys(charts).length) {
      activeTab = "charts";
    } else if (render.includes("grids") && Object.keys(grids).length) {
      activeTab = "grids";
    }

    new Renderer(this.chart).render(
      "add",
      { self: this, render, grids, charts, activeTab },
      (content) => {
        this._win = new PopupWindow(
          this.chart.elementId,
          "auto",
          closeDisabled,
        );
        this._win.render(content);

        new Renderer(this.chart).render(
          "data-search-results",
          { self: this.chart, data: [], loading: true },
          (content) => {
            d3ContainerEl.select("div.data-search-results").html(content);
          },
        );

        const searchData = (s: string) => {
          this.chart.dataProvider.searchData(s, (data: DataEntity[]) => {
            this._data = data;

            new Renderer(this.chart).render(
              "data-search-results",
              {
                self: this.chart,
                s,
                data,
                frequentlyUsed: frequentlyUsed.data,
              },
              (content) => {
                if (this.scanning) {
                  this.scanning = false;
                  this.chart.dataProvider.scanStop();
                }
                if (this.chart.d3ContainerEl) {
                  const filtersEl = this.chart.d3ContainerEl.select(
                    ".scanner > div > span",
                  );
                  if (filtersEl) {
                    filtersEl.html(`Filters`);
                  }
                }
                if (s && this.chart.d3ContainerEl) {
                  d3ContainerEl.select(".scanner").style("display", "block");
                } else {
                  d3ContainerEl.select(".scanner").style("display", "none");
                }
                d3ContainerEl.select("div.data-search-results").html(content);
              },
            );
          });
        };

        const searchIndicators = (s: string) => {
          this.chart.dataProvider.searchIndicators(s, (data: IndicatorDefinition[]) => {
            this._indicators = data;
            new Renderer(this.chart).render(
              "indicators-search-results",
              {
                self: this.chart,
                s,
                that: this,
                data,
                frequentlyUsed: frequentlyUsed.indicator,
              },
              (content) => {
                d3ContainerEl
                  .select("div.indicators-search-results")
                  .html(content);
              },
            );
          });
        };

        d3ContainerEl.select("input.data-search").on("keydown", (event: KeyboardEvent) => {
          setTimeout(() => {
            searchData((event.target as HTMLInputElement).value);
          }, 0);
        });
        (d3ContainerEl.select("input.data-search").node() as HTMLInputElement | null)?.focus();
        searchData("");

        d3ContainerEl
          .select("input.indicators-search")
          .on("keydown", (event: KeyboardEvent) => {
            setTimeout(() => {
              searchIndicators((event.target as HTMLInputElement).value);
            }, 0);
          });
        searchIndicators("");
      },
    );
  }

  addAlert(): void {
    new Renderer(this.chart).render("alert", { self: this }, (content) => {
      this._win = new PopupWindow(this.chart.elementId, "auto");
      this._win.render(content);
      setTimeout(() => this.addAlertRule(1), 0);
    });
  }

  getYAxesFromOutputs(outputs: IndicatorOutput[] | undefined): YAxesGroup[] {
    const axes: Record<string, string[]> = {};
    if (!outputs) {
      return [];
    }
    for (const output of outputs) {
      if (!axes[output.y_axis]) {
        axes[output.y_axis] = [output.name];
      } else {
        axes[output.y_axis].push(output.name);
      }
    }
    const axesArr: YAxesGroup[] = [];
    for (const key of Object.keys(axes)) {
      axesArr.push({
        y_axis: key,
        keys: axes[key],
      });
    }
    return axesArr;
  }

  defaultAddData(
    data?: DataEntity | null,
    onAdded?: (() => void) | null,
  ): void {
    if (!data) {
      data = this._data?.[0] ?? null;
    }
    if (!data) {
      return;
    }
    const y_axes = this.getYAxesFromOutputs(data.details?.outputs);
    const axesMap: AxisAssignmentMap = {},
      scalesMap: ScaleAssignmentMap = {};
    const axes = ["New right axis", "New left axis"];
    for (var i = 0; i < y_axes.length; i++) {
      const k = y_axes[i].y_axis;
      axesMap[k] = i % 2 === 0 ? axes[0] : axes[1];
      scalesMap[k] = "linear";
    }
    const colorMap: Record<string, string> = {};
    switch (data.details?.type) {
      case "line":
        colorMap["color"] = "#e60049";
        break;
      case "candlestick":
        colorMap["bearish-candle"] = this.chart.defaultBearishCandleColor ?? "";
        colorMap["bullish-candle"] = this.chart.defaultBullishCandleColor ?? "";
        break;
    }

    this.chart.operationsHandler!.addData(
      data,
      0,
      axesMap,
      scalesMap,
      colorMap,
      onAdded,
    );
    this._data = null;
  }

  dataWindow(id: string): void {
    this._win?.closePopup();

    const found = this._data?.find((item) => item.id === id);
    const entry =
      found ?? this.getFrequentlyUsed().data.find((item) => item.id === id);
    if (!entry) {
      return;
    }
    // Narrow to the clicked entry: addData() reads `_data[0]`, so leaving the
    // full list here would add whichever entity sorts first, not the one
    // whose row the user clicked.
    this._data = [entry];

    if (
      !this.chart.panes ||
      (this.chart.panes && this.chart.panes.length === 0)
    ) {
      this.defaultAddData();
    } else {
      new Renderer(this.chart).render(
        "data",
        {
          self: this.chart,
          data: entry,
          y_axes: this.getYAxesFromOutputs(entry.details.outputs),
          title: entry.details.name,
        },
        (content) => {
          this._win = new PopupWindow(this.chart.elementId);
          this._win.render(content);

          const paneSelect = this.chart.d3ContainerEl
            .select("select.pane-select")
            .node() as HTMLSelectElement | null;
          if (paneSelect) {
            this.onPaneChange(paneSelect);
          }
        },
      );
    }
  }

  addData(): void {
    this._win?.closePopup();

    const i = parseInt(
      this._nodeInputValue("select.pane-select"),
    );
    const axesMap: AxisAssignmentMap = {};
    this.chart.d3ContainerEl
      .selectAll("select.axes-list")
      .each(function (this: BaseType, _d: unknown): void {
        const key = d3.select(this).attr("data-key");
        const value = (this as HTMLSelectElement).value;
        axesMap[key] = value;
      });

    const scalesMap: ScaleAssignmentMap = {};
    this.chart.d3ContainerEl
      .selectAll("select.scales-list")
      .each(function (this: BaseType, _d: unknown): void {
        const key = d3.select(this).attr("data-key");
        const value = (this as HTMLSelectElement).value as "linear" | "log";
        scalesMap[key] = value;
      });

    const colorMap: Record<string, string> = {};
    this.chart.d3ContainerEl.selectAll("div.color-list").each(function (this: BaseType, _d: unknown): void {
      const key = d3.select(this).attr("data-key");
      const value = d3.select(this).attr("data-value");
      colorMap[key] = value;
    });

    this.chart.operationsHandler!.addData(
      this._data?.[0] as DataEntity,
      i,
      axesMap,
      scalesMap,
      colorMap,
    );
    this._data = undefined;
  }

  onPaneChange(el: HTMLSelectElement): void {
    requestAnimationFrame(() => {
      const paneI = el.value;
      const pane = this.chart.panes ? this.chart.panes[parseInt(paneI, 10)] : undefined;
      let nextNewAxisDirection = "right";

      this.chart.d3ContainerEl
        .selectAll("select.axes-list")
        .each(function (this: BaseType, _d: unknown): void {
          const axEl = d3.select(this);
          const axes = ["New right axis", "New left axis", "Disable"];
          if (pane) {
            for (let j = 0; j < pane.yAxes.length; j++) {
              const yAxis = pane.yAxes[j];
              axes.push(yAxis.key);
            }
          }
          let content = "";
          let alreadySelected = false;
          for (let j = 0; j < axes.length; j++) {
            let selected =
              axEl.attr("data-preferred") &&
              axes[j]
                .toLowerCase()
                .includes(axEl.attr("data-preferred").toLowerCase());

            if (axes.length === 3) {
              // if new, select right, left, right, left etc.
              if (nextNewAxisDirection === "right" && j === 0) {
                selected = true;
              } else if (nextNewAxisDirection === "left" && j === 1) {
                selected = true;
              }
            }

            if (alreadySelected) {
              selected = false;
            }
            content += `<option value="${axes[j]}" ${selected ? "selected" : ""}>${axes[j].split("-").join(" ")}</option>`;
            if (selected) {
              alreadySelected = true;
            }
          }
          axEl.html(content);

          if (nextNewAxisDirection === "right") {
            nextNewAxisDirection = "left";
          } else if (nextNewAxisDirection === "left") {
            nextNewAxisDirection = "right";
          }
        });

      const self = this;
      this.chart.d3ContainerEl
        .selectAll("select.data-list")
        .each(function (this: BaseType, _d: unknown): void {
          const dEl = d3.select(this);
          let content = "";
          let alreadySelected = false;

          if (!pane) {
            const keys = Object.keys(self.chart.dataProvider.data?.[0] ?? {});
            for (let j = 0; j < keys.length; j++) {
              const key = keys[j];
              if (["date", "_date", "_dateObj"].includes(key)) {
                continue;
              }
              let selected =
                dEl.attr("data-preferred") &&
                key
                  .toLowerCase()
                  .includes(dEl.attr("data-preferred").toLowerCase());

              if (alreadySelected) {
                selected = false;
              }
              content += `<option value="${key}" ${selected ? "selected" : ""}>${key.split("-").join(" ")}</option>`;
              if (selected) {
                alreadySelected = true;
              }
            }
          } else {
            for (let j = 0; j < pane.metadata.length; j++) {
              for (let k = 0; k < pane.metadata[j].dataKeys.length; k++) {
                const key = pane.metadata[j].dataKeys[k].dataKey;
                let selected =
                  dEl.attr("data-preferred") &&
                  key
                    .toLowerCase()
                    .includes(dEl.attr("data-preferred").toLowerCase());

                if (alreadySelected) {
                  selected = false;
                }
                content += `<option value="${key}" ${selected ? "selected" : ""}>${key.split("-").join(" ")}</option>`;
                if (selected) {
                  alreadySelected = true;
                }
              }
            }
          }

          dEl.html(content);
        });

      this.chart.d3ContainerEl
        .selectAll("div.color-list")
        .each(function (this: BaseType, _d: unknown, i: number): void {
          const dEl = d3.select(this);

          let defaultColor: string | undefined;
          if (
            !self._indicator &&
            self._data &&
            (self._data[0] as DataEntity)?.details?.type === "candlestick"
          ) {
            if (i === 0) {
              defaultColor = self.chart.defaultBullishCandleColor;
            }
            if (i === 1) {
              defaultColor = self.chart.defaultBearishCandleColor;
            }
          }
          new ColorPicker(defaultColor ?? null, dEl.node() as HTMLElement);
        });
    });
  }

  onAxisChange(_el: HTMLSelectElement): void {
    // requestAnimationFrame(() => {
    //     console.log(el.value)
    // });
  }

  defaultPane(indicator: IndicatorDefinition | undefined): number {
    const outputs = indicator?.details?.outputs;
    if (!outputs) {
      return 0;
    }
    let allPriceAxes = true;
    for (let i = 0; i < outputs.length; i++) {
      const output = outputs[i];
      if (output.y_axis && output.y_axis !== "price") {
        allPriceAxes = false;
        break;
      }
    }
    if (allPriceAxes) {
      return 0;
    } else {
      return this.chart.panes.length;
    }
  }

  indicatorWindow(id: string): void {
    this._win?.closePopup();
    const found = this._indicators?.find((item) => item.id === id);
    if (found) {
      this._indicator = found;
    } else {
      this._indicator = this.getFrequentlyUsed().indicator.find(
        (item) => item.id === id,
      );
    }
    if (!this._indicator) {
      return;
    }

    const defaultPaneI = this.defaultPane(this._indicator);

    new Renderer(this.chart).render(
      "indicator",
      {
        self: this.chart,
        indicator: this._indicator,
        y_axes: this.getYAxesFromOutputs(this._indicator?.details?.outputs),
        title: this._indicator?.name,
        defaultPane: defaultPaneI,
      },
      (content) => {
        this._win = new PopupWindow(this.chart.elementId);
        this._win.render(content);

        const paneSelect = this.chart.d3ContainerEl
          .select("select.pane-select")
          .node() as HTMLSelectElement | null;
        if (paneSelect) {
          this.onPaneChange(paneSelect);
        }
      },
    );
  }

  _getDataMap(
    pane: PaneRecord | undefined,
    indicator: IndicatorDefinition | undefined,
  ): Record<string, IndicatorDataMapEntry> {
    const dataMap: Record<string, IndicatorDataMapEntry> = {};
    const columns = indicator?.details?.columns ?? [];
    for (let m = 0; m < columns.length; m++) {
      const colKey = columns[m];

      let value: string | undefined;
      if (!pane) {
        const keys = Object.keys(this.chart.dataProvider.data?.[0] ?? {});
        for (let j = 0; j < keys.length; j++) {
          const key = keys[j];
          if (["date", "_date", "_dateObj"].includes(key)) {
            continue;
          }

          let selected =
            key.toLowerCase().includes(colKey.toLowerCase()) &&
            !key.toLowerCase().startsWith("indicators-");
          if (selected) {
            value = key;
          }
        }
      } else {
        for (let j = 0; j < pane.metadata.length; j++) {
          for (let k = 0; k < pane.metadata[j].dataKeys.length; k++) {
            const key = pane.metadata[j].dataKeys[k].dataKey;
            let selected =
              key.toLowerCase().includes(colKey.toLowerCase()) &&
              !key.toLowerCase().startsWith("indicators-");

            if (selected) {
              value = key;
            }
          }
        }
      }
      const datasource: KeyToDataEntry =
        (value && this.chart.dataProvider.keyToData[value]) || {};
      const entry: IndicatorDataMapEntry = {
        source: datasource.source ?? "",
        name: datasource.name ?? "",
        interval: datasource.interval ?? "",
        value: value ?? "",
      };
      if (datasource.key !== undefined) {
        entry.dataKey = datasource.key;
      }
      dataMap[colKey] = entry;
    }
    return dataMap;
  }

  defaultAddIndicator(
    indicator?: IndicatorDefinition | null,
    inputs: Record<string, string | number> = {},
    onAdded?: (() => void) | null,
  ): void {
    if (!indicator) {
      indicator = this._indicator;
    }
    if (!indicator) {
      return;
    }
    const inputs_ = indicator.details?.inputs ?? [];
    const outputs = indicator.details?.outputs ?? [];
    const i = this.defaultPane(indicator);
    const pane = this.chart.panes[i];

    for (let j = 0; j < inputs_.length; j++) {
      const input = inputs_[j];
      if (!inputs[input.name] && input.default) {
        inputs[input.name] = input.default[0] as string | number;
      }
    }

    const y_axes = this.getYAxesFromOutputs(outputs);
    const axesMap: AxisAssignmentMap = {};
    const scalesMap: ScaleAssignmentMap = {};
    for (let j = 0; j < y_axes.length; j++) {
      const yAxis = y_axes[j];
      const preffered = yAxis.y_axis;

      const axes = ["New right axis", "New left axis", "Disable"];
      if (pane) {
        for (let j = 0; j < pane.yAxes.length; j++) {
          const yAxis = pane.yAxes[j];
          axes.push(yAxis.key);
        }
      }
      for (let j = 0; j < axes.length; j++) {
        let selected = axes[j].toLowerCase().includes(preffered.toLowerCase());

        if (selected) {
          axesMap[yAxis.y_axis] = axes[j];
        }
      }
      if (!axesMap[yAxis.y_axis]) {
        axesMap[yAxis.y_axis] = "New right axis";
      }

      scalesMap[yAxis.y_axis] = "linear";
    }

    const dataMap = this._getDataMap(pane, indicator);

    const colorMap: Record<string, string> = {};
    const cp = new ColorPicker("", document.createElement("div"));
    for (let j = 0; j < outputs.length; j++) {
      const output = outputs[j];
      // Start from the picker's cycled "next color" (advancing per output) so
      // each indicator added programmatically/deep-link gets a distinct color,
      // matching the interactive picker path (which uses cp.defaultColor).
      colorMap[output.name] =
        cp.colors[(ColorPicker.default + j) % cp.colors.length];
    }

    this.chart.operationsHandler!.addIndicator(
      indicator,
      i,
      inputs,
      axesMap,
      scalesMap,
      dataMap,
      colorMap,
      onAdded,
    );
    this._indicator = undefined;
  }

  addIndicator(): void {
    const i = parseInt(this._nodeInputValue("select.pane-select"));

    const inputs: Record<string, string> = {};
    let someInputEmpty = false;
    this.chart.d3ContainerEl.selectAll(".input").each(function (this: BaseType, _d: unknown): void {
      const key = d3.select(this).attr("data-key");
      const value = this instanceof HTMLInputElement || this instanceof HTMLSelectElement ? this.value : "";
      inputs[key] = value;
      if (!Utils.isNumeric(value)) {
        someInputEmpty = true;
      }
    });
    if (someInputEmpty) {
      alert("All inputs are required!");
      return;
    }

    this._win?.closePopup();

    const axesMap: Record<string, string> = {};
    this.chart.d3ContainerEl
      .selectAll("select.axes-list")
      .each(function (this: BaseType, _d: unknown): void {
        const key = d3.select(this).attr("data-key");
        axesMap[key] = (this as HTMLSelectElement).value;
      });

    const scalesMap: ScaleAssignmentMap = {};
    this.chart.d3ContainerEl
      .selectAll("select.scales-list")
      .each(function (this: BaseType, _d: unknown): void {
        const key = d3.select(this).attr("data-key");
        scalesMap[key] = (this as HTMLSelectElement).value as "linear" | "log";
      });

    const self = this;
    const dataMap: Record<string, IndicatorDataMapEntry> = {};
    this.chart.d3ContainerEl
      .selectAll("select.data-list")
      .each(function (this: BaseType, _d: unknown): void {
        const key = d3.select(this).attr("data-key");
        const value = (this as HTMLSelectElement).value;
        const datasource: KeyToDataEntry = self.chart.dataProvider.keyToData[value] || {};
        const entry: IndicatorDataMapEntry = {
          source: datasource.source ?? "",
          name: datasource.name ?? "",
          interval: datasource.interval ?? "",
          value: value ?? "",
        };
        if (datasource.key !== undefined) {
          entry.dataKey = datasource.key;
        }
        dataMap[key] = entry;
      });

    const colorMap: Record<string, string> = {};
    this.chart.d3ContainerEl.selectAll("div.color-list").each(function (this: BaseType, _d: unknown): void {
      const key = d3.select(this).attr("data-key");
      const value = d3.select(this).attr("data-value");
      colorMap[key] = value;
    });

    if (this._indicator) {
      this.chart.operationsHandler!.addIndicator(
        this._indicator,
        i,
        inputs,
        axesMap,
        scalesMap,
        dataMap,
        colorMap,
      );
    }
    this._indicator = undefined;
  }

  switchTheme(el: HTMLSelectElement): void {
    const value = el.value;
    localStorage.setItem(TradinyChart.ThemeKey, value);
    this.setTheme(value);
  }

  setTheme(theme = ""): void {
    d3.select(`#${this.chart.gridHandler!.options.elementId}`).attr(
      "class",
      `tradiny-chart ${theme} ${this.chart.size}`,
    );
  }

  drawSelect(): void {
    new DrawPicker(this.domHandler, () => {});
  }

  gridSelect(): void {
    new GridPicker(
      undefined,
      this.chart.d3ContainerEl.select(".controls").node() as HTMLElement,
      (grid) => {
        this.chart.gridHandler!.changeGrid(grid);
      },
      { icon: this.domHandler.icon },
    );
  }

  intervalSelect(): void {
    new IntervalPicker(
      undefined,
      this.chart.d3ContainerEl.select(".controls").node() as HTMLElement,
      (interval) => {
        const oldInterval = this.chart.controlsEl
          .select(".interval-icon")
          .text()
          .trim();
        this.chart.controlsEl.select(".interval-icon").html(interval);

        this.chart.operationsHandler!.onIntervalChange(oldInterval, interval);
      },
      { icon: this.domHandler.icon },
    );
  }

  addAlertRule(init = 0): void {
    const rulesEl = this.chart.d3ContainerEl.select(".alert-rules");
    let rulesSize = rulesEl.selectAll("*").size();
    if (init && rulesSize) {
      return;
    }

    if (!this.domAlert || init) {
      this.domAlert = new DOMRuleHandler(this.chart, ".alert-rules");
      this.domAlert.token();
    }

    rulesSize = rulesEl.selectAll("*").size();
    if (rulesSize) {
      this.domAlert.createOperator(rulesEl);
    }
    this.domAlert.initialize(rulesEl);
  }

  serializeRules(domRules: DOMRuleHandler): SerializedRules | null {
    const operatorEls = this.chart.d3ContainerEl.selectAll(
      ".rules .rule-operator",
    );
    const operators: string[] = [];
    operatorEls.each(function (this: BaseType, _d: unknown): void {
      operators.push(d3.select(this).property("value"));
    });
    const rules: Record<string, unknown>[] = [];
    for (const ruleId of Object.keys(domRules.rules)) {
      const rule = domRules.getRule(Number(ruleId));
      for (const key of Object.keys(rule)) {
        if (!rule[key]) {
          alert("All inputs are required!");
          return null;
        }
      }
      rules.push(rule);
    }

    // copy
    const dataProviderConfig = JSON.parse(
      JSON.stringify(this.chart.dataProvider.config),
    );
    const indicators = JSON.parse(JSON.stringify(domRules._indicators));

    const sides = ["1", "2"];
    const dataProviderConfigData2: Record<string, unknown>[] = [];
    for (let j = 0; j < rules.length; j++) {
      for (let k = 0; k < sides.length; k++) {
        const side = sides[k];
        const rule = rules[j];
        if (rule[`type${side}`] === "data") {
          dataProviderConfigData2.push({
            type: "data",
            source: rule[`source${side}`],
            name: rule[`name${side}`],
            interval: rule[`interval${side}`],
          });
        } else if (rule[`type${side}`] === "indicator") {
          const entry = indicators[rule[`indicator${side}`] as string];
          const indicatorId = entry.indicator.id;
          const firstDataKey = Object.keys(entry.indicator.dataMap)[0];
          const source = entry.indicator.dataMap[firstDataKey]?.source;
          const name = entry.indicator.dataMap[firstDataKey]?.name;
          const currentInterval = entry.indicator.dataMap[firstDataKey]?.interval;
          const selectedInterval = rule[`indicator_interval${side}`];

          dataProviderConfigData2.push({
            type: "data",
            source: source,
            name: name,
            interval: selectedInterval,
          });

          let indicatorDataProvider: Record<string, unknown> = JSON.parse(
            JSON.stringify(
              dataProviderConfig.data?.find(
                (obj: Record<string, unknown>) => obj.id === indicatorId,
              ),
            ),
          );
          if (currentInterval !== selectedInterval) {
            indicatorDataProvider = Utils.replaceAllInObj(
              indicatorDataProvider,
              `-${currentInterval}-`,
              `-${selectedInterval}-`,
            );
            indicatorDataProvider = Utils.replaceExactInObj(
              indicatorDataProvider,
              `${currentInterval}`,
              `${selectedInterval}`,
            );
            entry.indicator = Utils.replaceAllInObj(
              entry.indicator,
              `-${currentInterval}-`,
              `-${selectedInterval}-`,
            );
            entry.indicator = Utils.replaceExactInObj(
              entry.indicator,
              `${currentInterval}`,
              `${selectedInterval}`,
            );
          }
          dataProviderConfigData2.push(indicatorDataProvider);
        }
      }
    }

    dataProviderConfig.data = Utils.removeDuplicates(dataProviderConfigData2);

    const serialized = {
      operators,
      rules,
      dataProviderConfig,
      indicators,
    };
    return serialized;
  }

  saveAlert(): void {
    const message = this.chart.d3ContainerEl
      .select("textarea")
      .property("value") as string;
    if (!message) {
      alert("All inputs are required!");
      return;
    }
    const alertObj = this.domAlert ? this.serializeRules(this.domAlert) : null;
    if (alertObj) {
      this.chart.dataProvider.addAlert({ ...alertObj, message });
      this._win?.closePopup();
    }
  }

  optimizationEvents(): void {
    const strategyListEl = this.chart.d3ContainerEl.select(
      "select.strategy-list",
    );
    strategyListEl
      .on("change", (event: Event) => {
        const newStrategy = (event.target as HTMLSelectElement).value;
        const strategySetting = (
          this._indicator?.details?.optimization_strategies ?? []
        ).find((item) => item.strategy === newStrategy);

        const strategySettingsEl = this.chart.d3ContainerEl.select(
          "div.strategy-settings",
        );
        strategySettingsEl.html("");
        for (const [key, value] of Object.entries(strategySetting?.settings ?? {})) {
          const group = document.createElement("div");
          group.className = "input-group";

          const label = document.createElement("label");
          label.textContent = key;

          const input = document.createElement("input");
          input.type = "text";
          input.value = String(value);
          input.setAttribute("data-key", key);

          group.append(label, input);
          (strategySettingsEl.node() as HTMLElement).appendChild(group);
        }
      })
      .dispatch("change");
  }

  optimizeIndicator(): void {
    const strategy = this._nodeInputValue("select.strategy-list");

    const defaultPaneI = this.defaultPane(this._indicator);
    const dataMap = this._getDataMap(
      this.chart.panes[defaultPaneI],
      this._indicator,
    );
    this.chart.d3ContainerEl
      .select("div.strategy-result")
      .html("<p>Loading...</p>");
    this.chart.d3ContainerEl
      .select("div.strategy-submit")
      .style("display", "none");

    const strategySettings: Record<string, unknown> = {};
    for (const s of this._indicator?.details?.optimization_strategies ?? []) {
      if (s.strategy === strategy) {
        Object.assign(strategySettings, s.settings);
      }
    }
    for (const key of Object.keys(strategySettings)) {
      strategySettings[key] = this.chart.d3ContainerEl
        .select(`div.strategy-settings input[data-key="${key}"]`)
        .property("value");
    }

    this.chart.dataProvider.optimizeIndicatorParams(
      {
        strategy,
        strategySettings,
        indicator: this._indicator,
        dataMap,
        dataProviderConfig: this.chart.dataProvider.config,
        history: this.chart.dataProvider.data?.length ?? 0,
      },
      (data: IndicatorInputsMessage) => {
        const inputs = (data.inputs ?? {}) as Record<string, unknown>;
        const inputsStr = Object.entries(inputs)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(", ");
        const fitnessStr = data.best_fitness;

        this.chart.d3ContainerEl
          .select("div.strategy-result")
          .html(`<p>${inputsStr}, fitness=${fitnessStr}</p>`)

          .append("input")
          .attr("type", "button")
          .attr("value", "Use")
          .on("click", (event: MouseEvent) => {
            this.chart.renderer!.openTab(event, "tab-settings");
            for (const [key, value] of Object.entries(inputs)) {
              this.chart.d3ContainerEl
                .select(`.tab-settings input[data-key="${key}"]`)
                .property("value", value);
            }
          });
      },
    );
  }

  // TODO move to saveHandler
  getFrequentlyUsed(): { data: DataEntity[]; indicator: IndicatorDefinition[] } {
    const frequentlyUsed: { data: DataEntity[]; indicator: IndicatorDefinition[] } = { data: [], indicator: [] };
    // The stored record is `{ data: { data, source, name, interval } }`; the
    // picker rows are addressed by `id`, so the synthesized entry below is the
    // shape dataWindow() and the data-search-results template read before.
    const dataEntries = this.chart.saveHandler.getFrequentlyUsed("data");
    for (let i = 0; i < dataEntries.length; i++) {
      const d = dataEntries[i].data;
      if (!d || !("data" in d) || !d.data) {
        continue;
      }
      frequentlyUsed.data.push({
        details: d.data.details,
        id: `${d.source}-${d.name}`,
        name: d.name ?? "",
        type: "data",
      });
    }

    const indicatorEntries = this.chart.saveHandler.getFrequentlyUsed("indicator");
    for (let i = 0; i < indicatorEntries.length; i++) {
      const entry = indicatorEntries[i].data;
      if (entry && "indicator" in entry && entry.indicator) {
        frequentlyUsed.indicator.push(entry.indicator);
      }
    }
    return frequentlyUsed;
  }
}
