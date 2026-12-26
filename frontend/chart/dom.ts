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

import * as fc from "../vendor/d3fc";
import * as d3 from "d3";
import type { ChartContext, YAxisConfig } from "../types/chart";
import type { FcChart } from "../vendor/d3fc/types";
import { Utils } from "./utils.js";
import { DOMIconHandler } from "./dom/icon.js";
import { DOMControlsHandler } from "./dom/controls.js";

export class DOMHandler {
  chart: ChartContext;
  icon: DOMIconHandler;
  controls: DOMControlsHandler;

  constructor(chart: ChartContext) {
    this.chart = chart;

    this.icon = new DOMIconHandler(chart);
    this.controls = new DOMControlsHandler(this);
  }

  initializeDOMElements(): void {
    this.chart.d3ContainerEl = d3.select(
      "#" + this.chart.elementId,
    ) as unknown as d3.Selection<HTMLElement, unknown, null, undefined>;
    this.chart.domContainerEl = this.chart.d3ContainerEl.node()!;
    this.chart.d3ChartEls = [];
    this.chart.domChartEls = [];

    const initHeights = this.getInitHeights();
    const grid = this.calculateTemplateGrid(initHeights);
    const templateColumns = grid.templateColumns;
    const templateRows = grid.templateRows;

    this.chart.d3ContainerEl
      .style("display", "grid")
      .style("position", "relative")
      .style("grid-template-columns", templateColumns)
      .style("grid-template-rows", templateRows);

    this.chart.controlsOuterEl = this.chart.d3ContainerEl
      .append("div")
      .attr("class", "controls") as unknown as d3.Selection<HTMLElement, unknown, null, undefined>;

    this.chart.controlsEl = this.chart.controlsOuterEl
      .append("div")
      .attr("class", "controls-inner") as unknown as d3.Selection<HTMLElement, unknown, null, undefined>;

    for (let i = 0; i < this.chart.panes.length; i++) {
      this.initializeChartDOMEls(i);
    }

    this.chart.settingsEl = this.chart.d3ContainerEl
      .append("div")
      .attr("class", "settings")
      .style("display", "flex")
      .style("justify-content", "center")
      .style("align-items", "center") as unknown as d3.Selection<HTMLElement, unknown, null, undefined>;

    this.chart.settingsEl
      .append("button")
      .attr("class", "settings-button")
      .style("display", "flex")
      .style("justify-content", "center")
      .style("align-items", "center")
      .style("height", "20px")
      .style("width", "20px")

      .style("margin", "0")
      .style("padding", "0")
      // .style('border', '0')
      .style("background", "none")
      .on("click", this.controls.settingsWindow.bind(this.controls))
      .html(this.icon.getIcon("settings"));

    if (this.chart.features.includes("grid")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon grid-icon")
        .on("click", this.controls.gridSelect.bind(this.controls))
        .html(this.icon.getIcon("grid"));
    }

    if (this.chart.features.includes("interval")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon interval-icon")
        .on("click", this.controls.intervalSelect.bind(this.controls))
        .html(this.chart.dataProvider.interval);
    }

    if (this.chart.features.includes("add")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon")
        .on("click", () => {
          this.controls.addWindow();
        })
        .html(this.icon.getIcon("add"));
    }

    if (this.chart.features.includes("alert")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon")
        .on("click", () => {
          this.controls.addAlert();
        })
        .html(this.icon.getIcon("alert"));
    }

    if (this.chart.features.includes("drawing")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon drawing-icon")
        .on("click", this.controls.drawSelect.bind(this.controls))
        .html(this.icon.getIcon("drawing"));
    }

    if (this.chart.features.includes("save")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon save-icon")
        .on("click", () => {
          this.chart.saveHandler.windowSave();
        })
        .html(this.icon.getIcon("save"));
    }
    if (this.chart.features.includes("prompt")) {
      this.chart.controlsEl
        .append("div")
        .attr("class", "icon prompt-icon")
        .on("click", async () => {
          await this.controls.promptWindow();
        })
        .html(this.icon.getIcon("prompt"));
    }

    this.gridPositionsUpdated();
  }

  initializeChartDOMEls(i: number): void {
    const d3El = this.chart.d3ContainerEl
      .append("div")
      .attr("class", "chart") as unknown as d3.Selection<HTMLElement, unknown, null, undefined>;
    const domEl = d3El.node();
    this.chart.d3ChartEls[i] = d3El;
    this.chart.domChartEls[i] = domEl;

    // delimiters
    if (i >= 1) {
      this.chart.delimiterEls[i - 1] = this.chart.d3ContainerEl
        .append("div")
        .attr("class", "row-delimiter") as unknown as d3.Selection<HTMLElement, unknown, null, undefined>;
    }
  }

  gridPositionsUpdated(): void {
    this.chart.controlsOuterEl
      .style("grid-row", `1 / ${this.chart.panes.length * 2 + 1}`)
      .style("grid-column", "1");
    const grid = this.calculateTemplateGrid(this.chart.paneHeights);

    for (let i = 0; i < this.chart.panes.length; i++) {
      const pane = this.chart.panes[i];

      const leftAxes = pane.yAxes.filter((a) => a.orient === "left");
      const rightAxes = pane.yAxes.filter((a) => a.orient === "right");

      for (let j = 0; j < leftAxes.length; j++) {
        leftAxes[j].gridPosition = [grid.yGridAxes[0] + 1 - j, i * 2 + 1]; // x+1 for controls
      }
      for (let j = 0; j < rightAxes.length; j++) {
        rightAxes[j].gridPosition = [grid.yGridAxes[0] + 1 + j + 1 + 1, i * 2 + 1];
      }

      const paneGridPosition = [grid.yGridAxes[0] + 1 + 1, i * 2 + 1];
      pane.gridPosition = paneGridPosition;

      this.chart.d3ChartEls[i]
        .attr("data-i", i)
        .style("grid-column", paneGridPosition[0])
        .style("grid-row", paneGridPosition[1]);
    }

    this.chart.xAxisGridPosition = [
      grid.yGridAxes[0] + 1 + 1,
      this.chart.panes.length * 2,
    ];

    for (let i = 0; i < this.chart.panes.length; i++) {
      if (i < this.chart.panes.length - 1) {
        this.chart.delimiterEls[i].style(
          "grid-column",
          `${grid.yGridAxes[0] + 1} / ${grid.yGridAxes[0] + 1 + 2}`,
        ); // +1 for controls
      }
    }

    this.chart.settingsEl
      .style("grid-column", grid.yGridAxes[0] + 1 + 1 + 1) // +1 for controls
      .style("grid-row", this.chart.panes.length * 2);
  }

  gridUpdated(): void {
    this.chart.panes.forEach((pane, i: number) => {
      for (let j = 0; j < pane.yAxes.length; j++) {
        const yAxis = pane.yAxes[j];
        let height = this.chart.paneHeights[i];
        let padding = 0;
        if (yAxis.height && yAxis.position === "bottom") {
          if (this.chart.type === "webgl") {
            height *= yAxis.height / 100;
          }
          padding = this.chart.yAxisPadding ?? 0;
        }
        this.chart.yAxes[i][yAxis.key].scale.range([height, padding]); // svg height
      }
      Object.keys(this.chart.yAxes[i]).forEach((key) => {
        const yAxis = this.chart.yAxes[i][key];
        const axisGridPosition = yAxis.meta.gridPosition ?? [0, 0];

        let w = 0;
        if (yAxis.meta.orient === "left") {
          let column = axisGridPosition[0];
          column -= 1; // -1 for controls
          w = this.chart.yAxesWidths[0][column - 1];
        }
        if (yAxis.meta.orient === "right") {
          let column = axisGridPosition[0];
          column -= 1;
          const leftCols = this.chart.yAxesWidths[0].length + 1;
          w = this.chart.yAxesWidths[1][column - 1 - leftCols];
        }

        let minX = 0;
        if (yAxis.meta.orient === "left") {
          minX = -w;
        }
        let h = this.chart.paneHeights[i];
        if (yAxis.meta.height && yAxis.meta.position === "bottom") {
          h *= yAxis.meta.height / 100;
        }

        this.chart.yAxesSvg[i][key].attr("width", w);
        this.chart.yAxesSvg[i][key].attr("height", h);
        this.chart.yAxesSvg[i][key].attr("viewBox", `${minX} 0 ${w} ${h}`);

        yAxis.axis.ticks(this.chart.axisHandler.getYTicks(h));
      });
      const gridline = this.chart.enableGridLines
        ? this.chart.gridlines?.[i]
        : undefined;
      if (gridline) {
        gridline.xTicks(this.chart.axisHandler.getXTicks(this.chart.paneWidth));
        gridline.yTicks(this.chart.axisHandler.getYTicks(this.chart.paneHeights[i]));
      }
    });
  }

  gridSizesUpdated(): void {
    if (this.chart.paneHeights.length < this.chart.panes.length) {
      this.chart.paneHeights.push(
        this.chart.paneHeights[this.chart.paneHeights.length - 1],
      );
    }

    const fullHeight =
      this.chart.domContainerEl.clientHeight -
      this.chart.xAxisHeight -
      this.getSizeOfDelimiters();
    const sumHeights = this.chart.paneHeights.reduce(
      (partialSum: number, a: number) => partialSum + a,
      0,
    );
    const newHeights: number[] = [];

    for (let i = 0; i < this.chart.paneHeights.length; i++) {
      newHeights.push(fullHeight * (this.chart.paneHeights[i] / sumHeights));
    }

    const grid = this.calculateTemplateGrid(newHeights);

    const templateColumns = grid.templateColumns;
    const templateRows = grid.templateRows;

    this.chart.d3ContainerEl
      .style("display", "grid")
      .style("position", "relative")
      .style("grid-template-columns", templateColumns)
      .style("grid-template-rows", templateRows);

    this.chart.xScale.range([0, this.chart.paneWidth]);
    this.chart.xAxisSvg
      ?.attr("width", this.chart.paneWidth)
      ?.attr("height", this.chart.xAxisHeight);
    this.chart.xAxisEl
      ?.style("grid-column", this.chart.xAxisGridPosition[0])
      ?.style("grid-row", this.chart.xAxisGridPosition[1]);
    this.chart.xAxis?.ticks(
      this.chart.axisHandler.getXTicks(this.chart.paneWidth),
    );

    this.chart.panes.forEach((_pane, i: number) => {
      Object.keys(this.chart.yAxes[i]).forEach((key: string) => {
        const yAxis = this.chart.yAxes[i][key];
        const axisGridPosition = yAxis.meta.gridPosition ?? [0, 0];

        this.chart.d3ContainerEl
          .select(
            `div.y-axis-${Utils.toAlphanumeric(this.chart.panes[i].name)}-${Utils.toAlphanumeric(yAxis.meta.key)}`,
          )
          .style("grid-column", axisGridPosition[0])
          .style("grid-row", axisGridPosition[1]);

        let w = 0;
        if (yAxis.meta.orient === "left") {
          const column = axisGridPosition[0];
          w = this.chart.yAxesWidths[0][column - 1];
        }
        if (yAxis.meta.orient === "right") {
          const column = axisGridPosition[0];
          w = this.chart.yAxesWidths[1][column - 1];
        }

        this.chart.yAxesSvg[i][key].attr("width", w);
      });
    });
  }

  getSizeOfDelimiters(): number {
    let ds: number;
    if (this.chart.size === "small") {
      ds = 15;
    } else {
      ds = 5;
    }

    return (this.chart.panes.length - 1) * ds;
  }

  getInitHeights(): number[] {
    const fullHeight =
      this.chart.domContainerEl.clientHeight -
      this.chart.xAxisHeight -
      this.getSizeOfDelimiters(); // minus X-axis
    const initHeights: number[] = [];
    const heights: number[] = [];
    let sumHeights = 0;
    for (let i = 0; i < this.chart.panes.length; i++) {
      const pane = this.chart.panes[i];
      let height = 1;
      if (pane.height) {
        height = pane.height;
      }
      heights.push(height);
      sumHeights += height;
    }
    for (let i = 0; i < this.chart.panes.length; i++) {
      const percentRatio = (100 * heights[i]) / sumHeights / 100;
      initHeights.push(percentRatio * fullHeight);
    }
    return initHeights;
  }

  calculateTemplateGrid(paneHeights?: number[]): { yGridAxes: number[]; templateColumns: string; templateRows: string } {
    // calculate amount of axes to setup a grid
    const yGridAxes = [0, 0]; // left, right
    for (let i = 0; i < this.chart.panes.length; i++) {
      const pane = this.chart.panes[i];

      const leftAxes = pane.yAxes.filter((a: YAxisConfig) => a.orient === "left").length;
      if (yGridAxes[0] < leftAxes) {
        yGridAxes[0] = leftAxes;
      }

      const rightAxes = pane.yAxes.filter((a: YAxisConfig) => a.orient === "right").length;
      if (yGridAxes[1] < rightAxes) {
        yGridAxes[1] = rightAxes;
      }
    }

    const widths: number[][] = [[], []]; // 0 = left, 1 = right
    this.chart.yAxesPrecision = {};
    this.chart.yAxesDivision = {};

    for (let i = 0; i < yGridAxes[0]; i++) {
      widths[0].push(0); // min
    }
    for (let i = 0; i < yGridAxes[1]; i++) {
      widths[1].push(0); // min
    }
    for (let lr = 0; lr < 2; lr++) {
      const orient = lr === 0 ? "left" : "right";
      const _widths = widths[lr];
      for (let li = 0; li < yGridAxes[1]; li++) {
        for (let i = 0; i < this.chart.panes.length; i++) {
          const pane = this.chart.panes[i];
          const axes = pane.yAxes.filter((a: YAxisConfig) => a.orient === orient);
          for (let j = axes.length - 1; j >= 0; j--) {
            const axis = axes[j];

            for (let k = 0; k < pane.metadata.length; k++) {
              for (let l = 0; l < pane.metadata[k].dataKeys.length; l++) {
                const key = pane.metadata[k].dataKeys[l];
                if (axis.key === key.yAxis) {
                  let idx: number | undefined;
                  if (lr === 0) {
                    idx = axes.length - 1 - j;
                  }
                  if (lr === 1) {
                    idx = j;
                  }
                  // find first datapoint with a defined value
                  let datapoint: number | undefined = undefined;
                  if (!this.chart.dataProvider.data) {
                    return { yGridAxes, templateColumns: "", templateRows: "" };
                  }

                  for (
                    let m = 0;
                    m < this.chart.dataProvider.data.length;
                    m++
                  ) {
                    const dp = this.chart.dataProvider.revertDivision(
                      this.chart.dataProvider.data[m],
                      [key.dataKey],
                    );
                    const value = dp[key.dataKey];
                    datapoint = value === undefined ? undefined : Number(value);
                    if (datapoint) break;
                  }

                  const last300Points = this.chart.dataProvider.data.slice(
                    Math.max(this.chart.dataProvider.data.length - 300, 0),
                  ); // Get the last 300 points
                  let min = Infinity;
                  let max = -Infinity;
                  for (let m = 0; m < last300Points.length; m++) {
                    const dp = this.chart.dataProvider.revertDivision(
                      last300Points[m],
                      [key.dataKey],
                    );
                    const v = Number(dp[key.dataKey]);
                    if (v < min) {
                      min = v;
                    }
                    if (v > max) {
                      max = v;
                    }
                  }
                  if (min !== Infinity && max !== -Infinity) {
                    datapoint = parseFloat(Utils.filterInsignificantPrecision(
                      String(max),
                      min,
                      max,
                    ));
                  }

                  let w = Utils.getAxisWidthBasedOnSample(
                    axis.tickFormat === "si" ? (datapoint ?? 0) * 5 : (datapoint ?? 0), // this is usually 20% of the chart, therefore actual values will be 5x
                    axis.tickFormat === "si" ? axis.tickFormat : undefined,
                    this.chart.fontSize,
                  );

                  if (idx !== undefined && _widths[idx] < w) {
                    _widths[idx] = w;
                  }
                  const p = Utils.getPrecisionBasedOnSample(
                    datapoint ?? 0,
                    undefined, //axis.tickFormat
                  );

                  if (
                    !this.chart.yAxesPrecision[axis.key] ||
                    this.chart.yAxesPrecision[axis.key] < p
                  ) {
                    this.chart.yAxesPrecision[axis.key] = p;
                  }

                  const division =
                    this.chart.dataProvider.dividers[key.dataKey];
                  if (
                    !this.chart.yAxesDivision[axis.key] ||
                    (this.chart.yAxesDivision[axis.key] &&
                      this.chart.yAxesDivision[axis.key] < division)
                  ) {
                    this.chart.yAxesDivision[axis.key] = division;
                  }
                }
              }
            }
          }
        }
      }
    }

    this.chart.yAxesWidths = widths;

    if (paneHeights) {
      this.chart.paneHeights = paneHeights;
    } else {
      this.chart.paneHeights = [];

      for (let i = 0; i < this.chart.panes.length; i++) {
        this.chart.paneHeights[i] =
          (this.chart.domContainerEl.clientHeight -
            this.chart.xAxisHeight -
            this.getSizeOfDelimiters()) /
          this.chart.panes.length;
      }
    }

    let leftAxisNearChartWidth = 0;
    let leftAxisNearChartRealWidth = 0;
    for (let lr = 0; lr < 2; lr++) {
      const orient = lr === 0 ? "left" : "right";
      if (orient === "right") {
        continue;
      }
      for (let li = 0; li < yGridAxes[1]; li++) {
        for (let i = 0; i < this.chart.panes.length; i++) {
          const pane = this.chart.panes[i];
          const axes = pane.yAxes.filter((a: YAxisConfig) => a.orient === orient);
          for (let j = axes.length - 1; j >= 0; j--) {
            const axis = axes[j];

            for (let k = 0; k < pane.metadata.length; k++) {
              for (let l = 0; l < pane.metadata[k].dataKeys.length; l++) {
                const key = pane.metadata[k].dataKeys[l];
                if (axis.key === key.yAxis) {
                  let idx: number | undefined;
                  if (lr === 0) {
                    idx = axes.length - 1 - j;
                    idx = yGridAxes[0] - idx - 1;
                  }
                  // it is left axis and the one closest to the chart
                  if (orient === "left" && idx !== undefined && yGridAxes[0] === idx + 1) {
                    if (
                      axis.position === "bottom" &&
                      axis.orient === "left" &&
                      axis.key.endsWith("-volume")
                    ) {
                      // leave 0
                    } else {
                      leftAxisNearChartWidth = this.chart.yAxesWidths[lr][idx];
                    }
                    leftAxisNearChartRealWidth =
                      this.chart.yAxesWidths[lr][idx];
                  }
                }
              }
            }
          }
        }
      }
    }

    const sumLeft = widths[0].reduce((acc, curr) => acc + curr, 0);
    const sumRight = widths[1].reduce((acc, curr) => acc + curr, 0);
    this.chart.paneWidth =
      this.chart.domContainerEl.clientWidth -
      (this.chart.widthControls + sumLeft + sumRight);
    if (leftAxisNearChartWidth === 0) {
      this.chart.paneWidth += leftAxisNearChartRealWidth;
      this.chart.paneWidth += this.chart.widthControls;
    }

    // columns:
    let templateColumns = "";
    if (leftAxisNearChartWidth === 0) {
      templateColumns += `0px `;
    } else {
      templateColumns += `${this.chart.widthControls}px `;
    }
    // left axes
    for (let i = 0; i < yGridAxes[0]; i++) {
      if (i + 1 === yGridAxes[0] && leftAxisNearChartWidth === 0) {
        templateColumns += "0px ";
      } else {
        templateColumns += this.chart.yAxesWidths[0][i] + "px ";
      }
    }
    // chart column
    templateColumns += "1fr ";
    // right axes
    for (let i = 0; i < yGridAxes[1]; i++) {
      templateColumns += this.chart.yAxesWidths[1][i] + "px ";
    }

    // rows:
    let templateRows = "";
    // chart rows
    for (let i = 0; i < this.chart.panes.length; i++) {
      templateRows += `${this.chart.paneHeights[i]}px `;
      if (i < this.chart.panes.length - 1) {
        if (this.chart.size === "small") {
          templateRows += `15px `; // delimiter
        } else {
          templateRows += `5px `; // delimiter
        }
      }
    }
    // x-axis
    templateRows += this.chart.xAxisHeight + "px ";

    return {
      yGridAxes: yGridAxes,
      templateColumns: templateColumns,
      templateRows: templateRows,
    };
  }

  calculateTemplateRowsOnly(paneHeights?: number[]): string {
    if (paneHeights) {
      this.chart.paneHeights = paneHeights;
    } else {
      this.chart.paneHeights = [];

      for (let i = 0; i < this.chart.panes.length; i++) {
        this.chart.paneHeights[i] =
          (this.chart.domContainerEl.clientHeight -
            this.chart.xAxisHeight -
            this.getSizeOfDelimiters()) /
          this.chart.panes.length;
      }
    }

    // rows:
    let templateRows = "";
    // chart rows
    for (let i = 0; i < this.chart.panes.length; i++) {
      templateRows += `${this.chart.paneHeights[i]}px `;
      if (i < this.chart.panes.length - 1) {
        if (this.chart.size === "small") {
          templateRows += ` 15px `; // delimiter
        } else {
          templateRows += ` 5px `; // delimiter
        }
      }
    }
    // x-axis
    templateRows += this.chart.xAxisHeight + "px ";

    return templateRows;
  }

  loading(i: number, key?: string): void {
    if (!this.chart.loadingKeys) {
      this.chart.loadingKeys = [];
    }
    if (!this.chart.loadingKeys?.[i]) {
      (this.chart.loadingKeys ??= [])[i] = [];
    }
    if (key) {
      if (!this.chart.loadingKeys[i].includes(key)) {
        this.chart.loadingKeys[i].push(key);
      }
    }
    this.refreshLoading(i);
  }

  stopLoading(i: number, key?: string): void {
    const keys = this.chart.loadingKeys?.[i];
    if (key !== undefined && keys) {
      const idx = keys.indexOf(key);
      if (idx !== -1) keys.splice(idx, 1);
    }
    this.refreshLoading(i);
  }

  refreshLoading(i: number): void {
    const chartEl = this.chart.d3ChartEls[i];
    if (chartEl) {
      const toggleBtn = chartEl.select(`.legend-toggle-${i}`);
      if (toggleBtn) {
        if ((this.chart.loadingKeys?.[i]?.length ?? 0) === 0) {
          toggleBtn.html(this.icon.getIcon("down"));
        } else {
          toggleBtn.html(this.icon.getIcon("dots-loading"));
        }
      }
    }
  }

  createChart(i: number): void {
    const chartEl = this.chart.d3ChartEls[i];
    if (!this.chart.gridlines) {
      this.chart.gridlines = [];
    }
    if (!this.chart.crosshairs) {
      this.chart.crosshairs = [];
    }
    if (!this.chart.webglMultiSeries) {
      this.chart.webglMultiSeries = [];
    }
    if (!this.chart.svgMultiSeries) {
      this.chart.svgMultiSeries = [];
    }
    if (!this.chart.fcCharts) {
      this.chart.fcCharts = [];
    }

    if (this.chart.enableGridLines) {
      this.chart.gridlines[i] = fc.annotationSvgGridline();
    }
    this.chart.crosshairs[i] = fc
      .annotationSvgCrosshair()
      .y((d: { y?: number }) => d?.y ?? 0)
      .x((d: { x?: number }) => d?.x ?? 0)
      // The vendored crosshair renders its line handles' label text by binding
      // the crosshair datum object; without this, the handle shows
      // "[object Object]" at the top of the chart. The y-axis value label and
      // the x-axis date label (AxisHandler) are the real crosshair readouts.
      .yLabel(() => "")
      .xLabel(() => "");

    if (this.chart.type === "webgl") {
      this.chart.webglMultiSeries[i] = fc
        .seriesWebglMulti()
        .series(this.chart.series ?? []);
    }
    const series: import("../vendor/d3fc/types").FcComponent[] = [];
    if (this.chart.enableGridLines) {
      series.push(this.chart.gridlines[i]!);
    }
    series.push(this.chart.crosshairs[i]!);

    if (this.chart.type === "svg") {
      series.push(...(this.chart.series ?? []));
    }
    this.chart.svgMultiSeries[i] = fc.seriesSvgMulti().series(series);
    this.chart.svgMultiSeries[i].mapping((d: unknown) => d);

    if (this.chart.enableGridLines) {
      this.chart.gridlines[i]!.xTicks(
        this.chart.axisHandler.getXTicks(this.chart.paneWidth),
      );
      this.chart.gridlines[i]!.yTicks(
        this.chart.axisHandler.getYTicks(this.chart.paneHeights[i]),
      );
    }

    const fcChart = fc.chartCartesian({
      xScale: this.chart.xScale,
      yScale: this.chart.yAxes[i][this.chart.firstAxisKey[i]].scale,
    });

    if (this.chart.webglMultiSeries[i]) {
      fcChart.webglPlotArea(this.chart.webglMultiSeries[i]);
    }
    fcChart.svgPlotArea(this.chart.svgMultiSeries[i]!);

    this.chart.fcCharts[i] = fcChart as unknown as FcChart;

    chartEl.style("position", "relative");
    const legendEl = chartEl
      .append("div")
      .style("z-index", "1")
      .style("position", "absolute")
      .style("top", "5px")
      .style("left", "37px")
      .style("max-width", "75%");

    const legendWrapper = legendEl
      .append("div")
      .attr("class", "legend legend-collapsible");

    const toggleBtn = legendWrapper
      .append("div")
      .attr("class", `legend-toggle legend-toggle-${i}`)
      .attr("role", "button")
      .attr("tabindex", 0)
      .attr(
        "aria-expanded",
        this.chart.legendExpandedDefault ? "true" : "false",
      )
      .attr("title", "Toggle legend")
      .style("cursor", "pointer")
      .style("opacity", 0.5);
    if (i > 0) {
      legendEl.style("left", "7px");
    }

    // Use a generic icon if a dedicated one doesn't exist
    // Define icons for collapsed/expanded states
    let collapsedIconHtml;
    if (!this.chart.loadingKeys?.[i]?.length) {
      collapsedIconHtml = this.icon.getIcon("down");
    } else {
      collapsedIconHtml = this.icon.getIcon("dots-loading");
    }
    if (!this.chart.loadingKeys?.[i]) {
      (this.chart.loadingKeys ??= [])[i] = [];
    }

    const expandedIconHtml = this.icon.getIcon("up");
    toggleBtn.html(
      this.chart.legendExpandedDefault ? expandedIconHtml : collapsedIconHtml,
    );

    // Content container that we show/hide
    const legendContentEl = legendWrapper
      .append("div")
      .attr("class", "legend-content")
      .style("display", this.chart.legendExpandedDefault ? "" : "none");

    // Pure JS toggle handlers
    const toggleNode = toggleBtn.node();
    const contentNode = legendContentEl.node();
    const setExpanded = (expanded: boolean): void => {
      toggleBtn.attr("aria-expanded", expanded ? "true" : "false");
      if (contentNode) {
        contentNode.style.display = expanded ? "" : "none";
      }
      if (expanded) {
        toggleBtn.html(expandedIconHtml);
      } else {
        this.refreshLoading(i);
      }
      toggleBtn.attr("title", expanded ? "Collapse legend" : "Expand legend"); // optional
    };

    toggleNode?.addEventListener("click", () => {
      const expanded = toggleBtn.attr("aria-expanded") !== "true";
      setExpanded(expanded);
    });

    toggleNode?.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const expanded = toggleBtn.attr("aria-expanded") !== "true";
        setExpanded(expanded);
      }
    });

    // Build rows inside the collapsible content
    const pane = this.chart.panes[i];
    for (let j = 0; j < pane.metadata.length; j++) {
      const metadata = pane.metadata[j];
      if (!metadata.legend) {
        continue;
      }

      for (let k = 0; k < metadata.legend.length; k++) {
        const legend = metadata.legend[k];

        const rowEl = legendContentEl.append("div").attr("class", "row");
        if (legend.color) {
          rowEl.style("color", legend.color);
        }

        if (legend.icon) {
          rowEl.append("div").attr("class", "icon").html(legend.icon);
        } else {
          switch (metadata.type) {
            case "candlestick":
              rowEl
                .append("div")
                .attr("class", "icon")
                .html(this.icon.getIcon("candle"));
              break;
          }
        }

        const labelText = this.toLabelText(legend.label);
        rowEl.append("div").attr("class", "label").text(labelText);
      }
    }

    // this forces to create svg element
    chartEl
      .datum(this.chart.dataProvider.data)
      .call(this.chart.fcCharts[i]!);

    this.chart.d3ChartSvgEls[i] = chartEl.select(
      ".plot-area svg",
    ) as unknown as d3.Selection<SVGElement, unknown, null, undefined>;
    this.chart.drawingHandler?.create(i);
  }

  /**
   * Turns a legend label into display text. A label is either a plain string
   * or the { source, name, interval } triple the backend emits; the triple form
   * is resolved against the data provider's key-to-metadata map.
   */
  toLabelText(label: unknown): string {
    if (
      typeof label === "object" &&
      label !== null &&
      typeof (label as Record<string, unknown>).source === "string" &&
      typeof (label as Record<string, unknown>).name === "string"
    ) {
      const { source, name, interval } = label as {
        source: string;
        name: string;
        interval?: string;
      };
      const meta = this.chart.dataProvider.keyToMetadata[`${source}-${name}`];
      return meta && meta.name_label
        ? `${meta.name_label} (${name}), ${interval}`
        : `${name}, ${interval}`;
    }

    return String(label);
  }

  removeDOMEls(i: number): void {
    const pane = this.chart.panes[i]; // chart to be removed

    if (
      this.chart.d3ContainerEl &&
      this.chart.domChartEls &&
      this.chart.delimiterEls
    ) {
      (this.chart.domChartEls[i] as HTMLElement | undefined)?.remove(); // remove chart from DOM

      if (this.chart.panes.length === 2) {
        // remove delimiters from DOM
        this.chart.d3ContainerEl.selectAll(".delimiter").remove();
        this.chart.delimiterEls.splice(0, 1);
      } else if (this.chart.panes.length >= 3) {
        if (i - 1 < 0) {
          this.chart.delimiterEls.splice(i, 1);
          const delimiterEls = this.chart.d3ContainerEl
            .selectAll(".delimiter")
            .nodes();
          if (delimiterEls.length) {
            (delimiterEls[0] as HTMLElement | null)?.remove();
          }
        } else {
          this.chart.delimiterEls.splice(i - 1, 1);
          const delimiterEls = this.chart.d3ContainerEl
            .selectAll(".delimiter")
            .nodes();
          if (delimiterEls.length >= i) {
            (delimiterEls[i - 1] as HTMLElement | null)?.remove();
          }
        }
      }
    }

    // remove Y axes
    if (this.chart.yAxes[i]) {
      Object.keys(this.chart.yAxes[i]).forEach((key: string) => {
        const yAxis = this.chart.yAxes[i][key];
        if (this.chart.d3ContainerEl) {
          this.chart.d3ContainerEl
            .select(
              `.y-axis-${Utils.toAlphanumeric(pane.name)}-${Utils.toAlphanumeric(yAxis.meta.key)}`,
            )
            .remove();
        }
      });
    }
  }
}
