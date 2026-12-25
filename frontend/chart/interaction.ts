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
import * as fc from "../vendor/d3fc";
import type { ChartContext, DataRange } from "../types/chart";
import { Utils } from "./utils.js";

export class InteractionHandler {
  private chart: ChartContext;
  private resizeHandler: (...args: unknown[]) => void;

  constructor(chart: ChartContext) {
    this.chart = chart;
    this.resizeHandler = this.debounce(this.onResize.bind(this), 250, true);
  }

  setupAllInteractions(): void {
    this.chart.zoom = fc.zoom().on("zoom", (event: { transform?: { k: number } }) => {
      if (event.transform?.k == 1) {
        this.chart.renderHandler.render([this.chart.R.MOVE], event as unknown as Event);
      } else {
        this.chart.renderHandler.render([this.chart.R.ZOOM], event as unknown as Event);
      }
    });

    if (this.chart.d3ContainerEl) {
      this.chart.d3ContainerEl
        .selectAll<HTMLElement, unknown>(".x-axis")
        .call(this.axisZoomInteraction(null, "x"));
    }

    this.chart.panes.forEach((_pane, i: number) => {
      this.setupInteractions(i);
    });

    this.handleWindowResize();
  }

  setupInteractions(i: number): void {
    const svgMultiSeries = this.chart.svgMultiSeries?.[i];
    svgMultiSeries?.mapping(this.seriesMapping(i));

    var chartEl = this.chart.d3ChartEls?.[i];
    if (!chartEl) {
      return;
    }
    console.assert(
      Array.isArray(this.chart.dataProvider.data),
      "Expected plain array for bar-series",
    );
    var updateSelection = chartEl.datum(this.chart.dataProvider.data);
    var enterSelection = updateSelection.enter().append("g"); // Adjust tag as necessary
    enterSelection.call(this.chart.fcCharts![i]);
    updateSelection.call(this.chart.fcCharts![i]);
    updateSelection.exit().remove();

    chartEl.call(
      this.chart.zoom as unknown as (selection: unknown, ...args: unknown[]) => void,
      this.chart.xScale,
      this.chart.yAxes[i][this.chart.firstAxisKey[i]].scale,
    );

    Object.keys(this.chart.yAxes[i]).forEach((j) => {
      if (this.chart.firstAxisKey[i] !== j) return;
      const yAxis = this.chart.yAxes[i][j];
      this.chart.d3ContainerEl
        .selectAll<HTMLElement, unknown>(
          `.y-axis-${Utils.toAlphanumeric(this.chart.panes[i].name)}-${Utils.toAlphanumeric(yAxis.meta.key)}`,
        )
        .call(this.axisZoomInteraction(i, yAxis.meta.key));
    });

    this.setupPointer(i);
    this.setupContextMenu(i);

    if (i >= 1) {
      this.chart.delimiterEls?.[i - 1]?.call(
        this.setupDelimiterDrag(i - 1),
      );
    }

    this.chart.drawingHandler?.enableInteractions(i);
  }

  disableAllInteractions(): void {
    if (this.chart.panes.length <= 0) {
      return; // nothing to disable
    }

    const chartEls = this.chart.d3ChartEls;
    if (chartEls) {
      for (let i = 0; i < chartEls.length; i++) {
        // This will remove the zoom behavior from the elements
        chartEls[i]?.on(".zoom", null);
      }
    }

    if (this.chart.d3ContainerEl) {
      this.chart.d3ContainerEl.selectAll(".x-axis").on(".drag", null);
    }

    this.chart.panes.forEach((_pane, i: number) => {
      if (this.chart.yAxes[i]) {
        Object.keys(this.chart.yAxes[i]).forEach((j) => {
          const yAxis = this.chart.yAxes[i][j];
          const selector = `.y-axis-${Utils.toAlphanumeric(this.chart.panes[i].name)}-${Utils.toAlphanumeric(yAxis.meta.key)}`;

          if (this.chart.d3ContainerEl) {
            this.chart.d3ContainerEl.selectAll(selector).on(".drag", null);
          }
        });
      }
    });

    const pointers = this.chart.pointers;
    if (pointers) {
      for (let i = 0; i < pointers.length; i++) {
        pointers[i]?.on("point", null);
      }
    }

    const delimiterEls = this.chart.delimiterEls;
    if (delimiterEls) {
      for (let i = 0; i < this.chart.panes.length - 1; i++) {
        delimiterEls[i]?.on(".drag", null);
      }
    }

    for (let i = 0; i < this.chart.panes.length; i++) {
      this.chart.drawingHandler?.disableInteractions(i);
    }

    console.log("remove", this.chart.options?.gridPosition);
    this.removeWindowResizeHandler();
  }

  axisZoomInteraction(i: number | null, axis: string): d3.DragBehavior<HTMLElement, unknown, unknown> {
    return d3
      .drag<HTMLElement, unknown>()
      .on("start", this.onAxisZoomStart(i, axis).bind(this))
      .on("drag", this.onAxisZoom(i, axis).bind(this))
      .on("end", this.onAxisZoomEnd(i, axis).bind(this));
  }

  onAxisZoomStart(i: number | null, axis: string): (event: { x: number; y: number }) => void {
    return (event) => {
      this.chart.dataProvider.disableEvents();
      if (axis === "x") {
        this.chart._domain = this.chart.xScale.domain() as DataRange;
      } else {
        if (i !== null) {
          this.chart.yAxes[i][axis].meta.dynamic = false;
          this.chart._domain = this.chart.yAxes[i][axis].scale.domain() as DataRange;
        }
      }
      this.chart.initialPosition = { x: event.x, y: event.y };
    };
  }

  onAxisZoom(i: number | null, axis: string): (event: { x: number; y: number }) => void {
    return (event) => {
      if (axis === "x") {
        const dx = event.x - (this.chart.initialPosition?.x ?? 0);
        this._onAxisZoom(this.chart._domain ?? [0, 0], dx, i, axis);
        this.chart.renderHandler?.render([this.chart.R.X_DOMAIN]);
      } else {
        const dy = event.y - (this.chart.initialPosition?.y ?? 0);
        this._onAxisZoom(this.chart._domain ?? [0, 0], dy, i, axis);
        this.chart.renderHandler?.render([this.chart.R.Y_DOMAIN]);
      }
    };
  }

  _onAxisZoom(domain: DataRange, delta: number, i: number | null, axis: string): void {
    let startValue = domain[0];
    let endValue = domain[1];
    let range = endValue - startValue;
    let scaleFactor =
      1 - delta / (axis === "x" ? window.innerWidth : window.innerHeight);
    scaleFactor = Math.max(scaleFactor, 0.1);

    const midpointValue = (startValue + endValue) / 2;
    const newRange = range * scaleFactor;
    const newStartValue = midpointValue - newRange / 2;
    const newEndValue = midpointValue + newRange / 2;

    if (axis === "x") {
      // Update the yScale domain using calculated values
      this.chart.xScale.domain([newStartValue, newEndValue]);
    } else {
      // Update the yScale domain using calculated values

      if (i !== null) {
        this.chart.yAxes[i][axis].scale.domain([newStartValue, newEndValue]);
      }
    }
  }

  onAxisZoomEnd(_j: number | null, _axis: string): (event: unknown) => void {
    return (_event) => {
      this.chart.dataProvider.enableEvents();
      this.chart.renderHandler?.render();
    };
  }

  handleWindowResize(): void {
    window.addEventListener("resize", this.resizeHandler);
  }

  removeWindowResizeHandler(): void {
    window.removeEventListener("resize", this.resizeHandler);
  }

  // Handle resizing
  onResize(): void {
    this.chart.DOMHandler?.gridSizesUpdated();
    this.chart.DOMHandler?.gridUpdated();
    this.chart.renderHandler?.render();
  }

  debounce<T extends (...args: never[]) => void>(func: T, wait: number, immediate: boolean): (...args: Parameters<T>) => void {
    let timeout: ReturnType<typeof setTimeout> | null = null;

    return function (this: ThisParameterType<T>, ...args: Parameters<T>): void {
      const context = this;

      const later = (): void => {
        timeout = null;
        func.apply(context, args);
      };

      const callNow = immediate && !timeout;

      if (timeout !== null) {
        clearTimeout(timeout);
      }
      timeout = setTimeout(later, wait);

      if (callNow) {
        func.apply(context, args);
      }
    };
  }

  setupDelimiterDrag(j: number): d3.DragBehavior<HTMLElement, unknown, unknown> {
    let startY: number = 0;
    let initialpaneHeights: number[] = [];
    let paneHeights: number[] = [];
    let distanceDragged: number = 0;
    let currentTransform: d3.ZoomTransform[] = [];
    let isDragging = false;
    const drag = d3
      .drag<HTMLElement, unknown>()
      .on("start", (event) => {
        isDragging = false;
        this.chart.dataProvider.disableEvents();
        startY = event.y;
        initialpaneHeights = this.chart.paneHeights.slice(); // shallow copy
        const chartEls = this.chart.d3ChartEls;
        if (chartEls) {
          for (let k = 0; k < this.chart.panes.length; k++) {
            currentTransform[k] = d3.zoomTransform(
              chartEls[k]!.node()!,
            );
          }
        }
      })
      .on("drag", (event) => {
        isDragging = true;
        const endY = event.y;
        distanceDragged = endY - startY;
        for (let k = 0; k < initialpaneHeights.length; k++) {
          if (k === j) {
            paneHeights[k] = initialpaneHeights[k] + distanceDragged;
          } else if (k === j + 1) {
            paneHeights[k] = initialpaneHeights[k] - distanceDragged;
          } else {
            paneHeights[k] = initialpaneHeights[k];
          }
        }
        // a partial calculation to achieve more speed
        const templateRows =
          this.chart.DOMHandler?.calculateTemplateRowsOnly(paneHeights) ?? "";
        this.chart.d3ContainerEl.style("grid-template-rows", templateRows);
        this.chart.DOMHandler?.gridUpdated();
        this.chart.renderHandler?.render();
        // this.chart.renderHandler.render([this.chart.R.Y_DOMAIN]);
      })
      .on("end", (_event) => {
        if (!isDragging) {
          return;
        }
        // reset zoom

        for (let k = 0; k < this.chart.panes.length; k++) {
          const scaleFactor = paneHeights[k] / initialpaneHeights[k];

          let adjustedTransform = d3.zoomIdentity
            .translate(
              currentTransform[k].x,
              currentTransform[k].y * scaleFactor,
            )
            .scale(currentTransform[k].k);

          this.chart.zoom?.extent([
            [0, 0],
            [this.chart.paneWidth, paneHeights[k]],
          ]);
          this.chart.d3ChartEls?.[k]?.call(
            d3.zoom().transform as never,
            adjustedTransform,
          );
        }

        initialpaneHeights = paneHeights;

        // full update
        const grid = this.chart.DOMHandler?.calculateTemplateGrid(paneHeights) ?? {
          templateColumns: "",
          templateRows: "",
        };
        const templateColumns = grid.templateColumns;
        const templateRows = grid.templateRows;
        this.chart.d3ContainerEl
          .style("grid-template-columns", templateColumns)
          .style("grid-template-rows", templateRows);

        this.chart.DOMHandler?.gridUpdated();
        this.chart.renderHandler?.render();

        this.chart.dataProvider.enableEvents();
        isDragging = false;
      });
    return drag;
  }

  seriesMapping(i: number): (data: unknown[], index: number, series: unknown[]) => unknown {
    return (data, index, series) => {
      if (
        this.chart.enableGridLines &&
        series[index] === this.chart.gridlines?.[i]
      ) {
        return data[index];
      }
      if (series[index] === this.chart.crosshairs?.[i]) {
        // crosshair
        if (!this.chart.mousePosition || !this.chart.mousePosition.position) {
          return [{ x: -5, y: -5 }]; // hide because mouse is outside
        }
        if (i === this.chart.mousePosition.i) {
          return [this.chart.mousePosition.position];
        } else {
          return [{ x: this.chart.mousePosition.position.x, y: -5 }];
        }
      }
      return data;
    };
  }

  setupPointer(i: number): void {
    const pointer = fc.pointer().on("point", this.pointerEvent(i));
    if (!this.chart.pointers) {
      this.chart.pointers = [];
    }
    this.chart.pointers[i] = pointer;

    this.chart.d3ChartEls?.[i]?.call(pointer);
  }

  pointerEvent(i: number): (event: Array<{ x: number; y: number }>) => void {
    return (event) => {
      this.chart.mousePosition = {
        // update mouse position
        i,
        position: event[0],
      };
      this.chart.renderHandler?.render([this.chart.R.CROSSHAIR]);
    };
  }

  setupContextMenu(_i: number): void {
    // TODO
  }
}
