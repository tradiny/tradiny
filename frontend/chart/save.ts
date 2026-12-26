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

import { Renderer } from "../renderer.js";
import { PopupWindow } from "../window.js";
import { Utils } from "./utils.js";
import type { ChartContext } from "../types/chart";
import type { BackendDate, ChartOptions, DataEntity, DataProviderConfig, PaneConfig, SerializedDrawingLine, SerializedDrawingPaneData } from "../types/backend";
import type { IndicatorDefinition } from "../types/config";
import { GridHandler } from "./grid.js";
import { bindLabels as bindDrawingLabels } from "./drawing.js";
import TradinyChart from "./index.js";
import type {
  DrawingLine,
  DrawingPaneData,
  DrawingPoint,
} from "./drawing.js";

/** The two frequently-used buckets persisted under SaveHandler.frequentlyUsedKey. */
export type FrequentlyUsedType = "data" | "indicator";

/**
 * The payload recorded when a data/indicator is used, discriminated by which
 * field is present. For type "data" it carries the data entity plus the
 * resolved source/name/interval; for type "indicator" it carries the
 * indicator definition only.
 */
export type FrequentlyUsedEntry =
  | { data: DataEntity; source: string; name: string; interval: string | null; indicator?: undefined }
  | { indicator: IndicatorDefinition; data?: undefined; source?: undefined; name?: undefined; interval?: undefined };

/** One localStorage record: the entry plus how often it was used. */
export type FrequentlyUsedRecord = { data: FrequentlyUsedEntry; count: number };

/**
 * A chart config as stored in localStorage under SaveHandler.chartsKey, and
 * the record SaveHandler.loadGrid feeds back through _loadChart.
 *
 * `options` is the ChartOptions the chart was initialized from, minus the keys
 * that cannot be stored (gridHandler, grid, gridPosition, elementId); the
 * drawingData is the wire form produced by serializeDrawing.
 */
export interface SerializedChartConfig {
  id: string;
  name: string;
  options: ChartOptions;
  dataProviderConfig: DataProviderConfig;
  drawingData: SerializedDrawingPaneData[] | null;
}

/** A grid config as stored in localStorage under SaveHandler.gridsKey. */
export interface SerializedGridConfig {
  id: string;
  name: string;
  grid: string;
  options: ChartOptions;
  colWidths: number[];
  rowHeights: number[];
  chartConfigs: Record<string, SerializedChartConfig>;
}

export class SaveHandler {
  static chartsKey = "MyCharts";
  static gridsKey = "MyGrids";
  static frequentlyUsedKey = "MyFrequentlyUsed";
  private chart: ChartContext;
  private _win: PopupWindow | null = null;

  constructor(chart: ChartContext) {
    this.chart = chart;
  }

  windowSave(): void {
    new Renderer(this.chart).render("save", { self: this, title: "Save" }, (content) => {
      this._win = new PopupWindow(this.chart.elementId, 400);
      this._win.render(content);
      const input = this.chart.d3ContainerEl.select("input.save-chart");
      if (input && input.node()) {
        (input.node() as HTMLInputElement).focus();
      }
    });
  }

  getGrids(): Record<string, SerializedGridConfig> {
    const grids = localStorage.getItem(SaveHandler.gridsKey);
    if (!grids) {
      return {};
    } else {
      return JSON.parse(grids) as Record<string, SerializedGridConfig>;
    }
  }

  getCharts(): Record<string, SerializedChartConfig> {
    const charts = localStorage.getItem(SaveHandler.chartsKey);
    if (!charts) {
      return {};
    } else {
      return JSON.parse(charts) as Record<string, SerializedChartConfig>;
    }
  }

  loadChart(id: string): void {
    this.chart.DOMHandler?.controls.closeWindow();

    const charts = this.getCharts();
    const chart = charts[id];
    if (!chart) {
      return;
    }

    // The wipe empties the container; the array check must happen after it,
    // not gate it, or a chart saved before the DOM was built skips the wipe.
    if (this.chart.d3ContainerEl) {
      this.chart.dataProvider.close();
      this.chart.interactionHandler?.disableAllInteractions();
      this.chart.dataProvider.disableEvents();

      // remove all panes
      for (let i = 0; i < (this.chart.panes?.length ?? 0); i++) {
        this.chart.operationsHandler?._removePane(0, false);
      }

      // wipe all other elements
      this.chart.d3ContainerEl.selectAll("*").remove();
    }

    this._loadChart(
      chart,
      this.chart.elementId,
      this.chart.gridPosition ?? null,
      this.chart.gridHandler ?? null,
      () => {},
    );
  }

  /**
   * Loads a stored chart config into the handler's chart, recreating it from
   * the stored options.
   *
   * `chart` is the localStorage record; its options are the chart config the
   * chart was originally initialized from, so they are fed back through
   * TradinyChart.initialize with the live element id and grid handler restored
   * on top.
   */
  _loadChart(
    chart: SerializedChartConfig,
    elementId: string | null,
    gridPosition: string | null,
    gridHandler: GridHandler | null,
    onDone: () => void,
  ): void {
    const options: ChartOptions = chart.options;
    options.dataProvider = chart.dataProviderConfig;

    if (elementId) {
      options.elementId = elementId;
    }
    if (gridPosition) {
      options.gridPosition = gridPosition;
    }
    if (gridHandler) {
      options.gridHandler = gridHandler;
    }

    // recreate
    const targetChart = this.chart as unknown as TradinyChart;
    targetChart.initialize(options, () => {
      if (chart.drawingData) {
        this.chart.drawingData = this.unserializeDrawing(chart.drawingData) ?? undefined;
        this.chart.drawingHandler?.setMaxId();
      }

      onDone();
    });
  }
  removeGrid(id: string, event: Event): void {
    if (confirm(`Are you sure you want to remove grid #${id}?`)) {
      let grids = JSON.parse(localStorage.getItem(SaveHandler.gridsKey) || "{}");
      delete grids[id];
      localStorage.setItem(SaveHandler.gridsKey, JSON.stringify(grids));

      const parentElement = (event.target as Element)?.closest("tr");

      if (parentElement) {
        parentElement.remove();
      }
    }
  }

  removeChart(id: string, event: Event): void {
    if (confirm(`Are you sure you want to remove chart #${id}?`)) {
      let charts = JSON.parse(localStorage.getItem(SaveHandler.chartsKey) || "{}");
      delete charts[id];
      localStorage.setItem(SaveHandler.chartsKey, JSON.stringify(charts));

      const parentElement = (event.target as Element)?.closest("tr");

      if (parentElement) {
        parentElement.remove();
      }
    }
  }

  saveChart(): void {
    const input = this.chart.d3ContainerEl.select("input.save-chart");
    const name = (input.node() as HTMLInputElement)?.value || "";
    const id = `${this.chart.id}-${Utils.toAlphanumeric(name)}`;

    if (this._win) {
      this._win.closePopup();
    }

    const chartConfig = this._saveChart(id, name);

    if (!localStorage.getItem(SaveHandler.chartsKey)) {
      localStorage.setItem(SaveHandler.chartsKey, JSON.stringify({}));
    }
    let charts = JSON.parse(localStorage.getItem(SaveHandler.chartsKey) || "{}");
    charts[id] = chartConfig;
    localStorage.setItem(SaveHandler.chartsKey, JSON.stringify(charts));
  }

  _saveChart(id: string, name: string): SerializedChartConfig {
    const options: ChartOptions = this.chart.options ?? {};
    options.indicatorMetadataAlreadyAdded = true;
    const panes: PaneConfig[] = this.chart.panes;
    options.panes = panes; // update options with panes

    for (let i = 0; i < panes.length; i++) {
      panes[i].height = this.chart.paneHeights[i]; // preserve heights
    }

    const copiedOptions = Utils.deepCopy(options);

    delete copiedOptions.gridHandler;
    delete copiedOptions.grid;
    delete copiedOptions.gridPosition;
    delete copiedOptions.elementId;

    const chartConfig: SerializedChartConfig = {
      id: id,
      name: name,
      options: copiedOptions,
      dataProviderConfig: this.chart.dataProvider.config,
      drawingData: this.serializeDrawing(this.chart.drawingData),
    };

    return chartConfig;
  }

  loadGrid(id: string): void {
    this.chart.DOMHandler?.controls.closeWindow();

    const gridHandler = this.chart.gridHandler;
    if (!gridHandler) {
      return;
    }
    gridHandler.destroyGrid(true);

    const grids = this.getGrids();
    const gOpts = grids[id];
    if (!gOpts) {
      return;
    }

    gridHandler.options = gOpts.options;
    gridHandler.colWidths = gOpts.colWidths;
    gridHandler.rowHeights = gOpts.rowHeights;

    gridHandler.createGrid(true);

    const [row_len, col_len] = gridHandler.getGrid();
    for (let row = 1; row <= row_len; row++) {
      for (let col = 1; col <= col_len; col++) {
        const pos = `${row}x${col}`;

        const chart = new TradinyChart();

        const chartOptions = gOpts.chartConfigs[pos];
        if (!chartOptions) {
          continue;
        }

        chart.saveHandler._loadChart(
          chartOptions,
          gridHandler.getElementId(row, col),
          pos,
          gridHandler,
          () => {
            gridHandler.setChart(pos, chart); // set reference
          },
        );
      }
    }

    gridHandler.resize();
  }

  saveGrid(): void {
    const input = this.chart.d3ContainerEl.select("input.save-grid");
    const name = (input.node() as HTMLInputElement)?.value || "";
    const id = `Trad-Grid${Math.random()
      .toString(16)
      .slice(2)}-${Utils.toAlphanumeric(name)}`;

    if (this._win) {
      this._win.closePopup();
    }

    const g = this.chart.gridHandler;
    if (!g) {
      return;
    }

    const [row_len, col_len] = g.getGrid();
    const chartConfigs: Record<string, SerializedChartConfig> = {};
    for (let row = 1; row <= row_len; row++) {
      for (let col = 1; col <= col_len; col++) {
        const position = `${row}x${col}`;
        const chart = g.getChart(position);
        if (!chart) {
          continue;
        }
        const chart_id = `${chart.id}`;
        const chart_name = `grid-${position}`;
        chartConfigs[position] = chart.saveHandler._saveChart(
          chart_id,
          chart_name,
        );
      }
    }

    const options = Utils.deepCopy(g.options);
    options.grid = `${row_len}x${col_len}`;

    const gridConfig: SerializedGridConfig = {
      id,
      name,
      grid: options.grid,
      options: options,
      colWidths: g.colWidths,
      rowHeights: g.rowHeights,
      chartConfigs,
    };

    if (!localStorage.getItem(SaveHandler.gridsKey)) {
      localStorage.setItem(SaveHandler.gridsKey, JSON.stringify({}));
    }
    let grids = JSON.parse(localStorage.getItem(SaveHandler.gridsKey) || "{}");
    grids[id] = gridConfig;
    localStorage.setItem(SaveHandler.gridsKey, JSON.stringify(grids));
  }

  /**
   * Converts the wire form of the drawing annotations back into the live
   * DrawingPaneData[] the drawing handler renders.
   *
   * The stored points are absolute date strings; they are converted to the
   * chart's numeric x-index space here, against the data the provider currently
   * holds, so a drawing survives a reload but does not follow a different data
   * range.
   */
  unserializeDrawing(
    drawingData: SerializedDrawingPaneData[] | null | undefined,
  ): DrawingPaneData[] | null {
    if (!drawingData) {
      return null;
    }
    const data = this.chart.dataProvider.data ?? [];
    const interval = this.chart.dataProvider.interval ?? "1h";
    const unserialized: DrawingPaneData[] = [];

    for (let i = 0; i < drawingData.length; i++) {
      const ddata = drawingData[i]!;
      const lines: DrawingLine[] = [];

      for (let j = 0; j < ddata.lines.length; j++) {
        const d = ddata.lines[j]!;

        const x = this.chart.xScale;
        const y = this.chart.yAxes[d.i]?.[this.chart.firstAxisKey[d.i]!]?.scale;

        const divider = () => {
          // TODO just taking first key
          const key = Object.keys(this.chart.dataProvider.dividers)[0];
          return (value: number) => {
            return this.chart.dataProvider.preciseDivide(
              value,
              this.chart.dataProvider.dividers[key]!,
            );
          };
        };

        const line: DrawingLine = {
          type: d.type,
          i: d.i,
          id: d.id,
          points: Utils.unserializeRelativePoints(
            Object.fromEntries(
              d.points.map((point, index) => [String(index), point]),
            ),
            data,
            interval,
            divider(),
          ).map((point) => Object.assign(point as DrawingPoint)),
          color: d.color ?? null,
          width: d.width,
          move: d.move,
          movePoints: d.movePoints,
        };

        switch (d.type) {
          case "ruler":
            line.labels = this.chart.drawingHandler
              ? bindDrawingLabels(
                  line,
                  this.chart.drawingHandler.rulerLabels(d.i, x, y),
                )
              : [];
            break;
          case "fib":
            line.labels = this.chart.drawingHandler
              ? bindDrawingLabels(
                  line,
                  this.chart.drawingHandler.fibLabels(d.i, x, y),
                )
              : [];
            break;
          case "text":
            line.labels = this.chart.drawingHandler
              ? bindDrawingLabels(
                  line,
                  this.chart.drawingHandler.textLabels(d.i, x, y),
                )
              : [];
            break;
          default:
            line.labels = [];
            break;
        }
        lines.push(line);
      }
      unserialized.push({ lines });
    }
    return unserialized;
  }

  /**
   * Converts the live drawings into the wire form stored in localStorage and
   * sent to the backend.
   *
   * Returns null when there is nothing to store, which is what the save path
   * writes for a chart with no annotations.
   */
  serializeDrawing(
    drawingData: DrawingPaneData[] | null | undefined,
  ): SerializedDrawingPaneData[] | null {
    if (!drawingData) {
      return null;
    }
    const data = this.chart.dataProvider.data ?? [];
    const interval = this.chart.dataProvider.interval ?? "1h";
    const serializedDrawing: SerializedDrawingPaneData[] = [];

    for (let i = 0; i < drawingData.length; i++) {
      const ddata = drawingData[i]!;
      const lines: SerializedDrawingLine[] = [];

      for (let j = 0; j < ddata.lines.length; j++) {
        const d = ddata.lines[j]!;

        const s: SerializedDrawingLine = {
          type: d.type,
          i: d.i,
          id: d.id,
          points: Utils.serializeAbsolutePoints(
            Object.fromEntries(
              d.points.map((point, index) => [String(index), point]),
            ),
            data,
            interval,
          ).map(([date, value]) => [date, value] as [BackendDate, number]),
          color: d.color,
          width: d.width,
          move: d.move,
          movePoints: d.movePoints,
        };

        const optional = ["fill", "opacity", "fib", "text", "size"] as const;

        for (const key of optional) {
          const value = d[key];
          if (value !== undefined) {
            (s as unknown as Record<string, unknown>)[key] = value;
          }
        }

        lines.push(s);
      }
      serializedDrawing.push({ lines });
    }
    return serializedDrawing.length === 0 ? null : serializedDrawing;
  }

  onUsed(type: FrequentlyUsedType, id: string, entry: FrequentlyUsedEntry): void {
    if (!localStorage.getItem(SaveHandler.frequentlyUsedKey)) {
      localStorage.setItem(SaveHandler.frequentlyUsedKey, JSON.stringify({}));
    }
    const frequentlyUsed: Record<FrequentlyUsedType, Record<string, FrequentlyUsedRecord>> = JSON.parse(
      localStorage.getItem(SaveHandler.frequentlyUsedKey) || "{}",
    );
    if (!frequentlyUsed[type]) {
      frequentlyUsed[type] = {};
    }
    if (!frequentlyUsed[type][id]) {
      frequentlyUsed[type][id] = { data: entry, count: 0 };
    }
    frequentlyUsed[type][id].count += 1;
    localStorage.setItem(
      SaveHandler.frequentlyUsedKey,
      JSON.stringify(frequentlyUsed),
    );
  }

  /**
   * Returns the stored records for the given bucket, sorted by usage count
   * descending and capped at 5.
   */
  getFrequentlyUsed(type: FrequentlyUsedType): FrequentlyUsedRecord[] {
    const frequentlyUsed = localStorage.getItem(SaveHandler.frequentlyUsedKey);
    if (!frequentlyUsed) {
      return [];
    }
    const parsed: Record<FrequentlyUsedType, Record<string, FrequentlyUsedRecord>> = JSON.parse(frequentlyUsed);
    if (!parsed[type]) {
      return [];
    }
    const items = parsed[type];
    const entries = Object.entries(items);
    const sortedEntries = entries.sort(([, a], [, b]) => b.count - a.count);
    const topEntries = sortedEntries.slice(0, 5);
    const topItems = Object.fromEntries(topEntries);
    return Object.values(topItems);
  }
}
