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
import type { D3DragEvent } from "d3";
import { ColorPicker } from "../colorpicker.js";
import { Renderer } from "../renderer.js";
import { PopupWindow } from "../window.js";
import { Utils } from "./utils.js";
import type { ChartScale } from "../types/chart";
import type { DrawTool } from "../drawpicker.js";
import type { DataProvider } from "./dataprovider.js";
import type { CustomTickDateFormatter } from "./customtickformatter.js";

/**
 * The datum shape bound to a draggable line segment rect: the parent line
 * plus the segment's index and endpoints.
 */
export interface LineRectDatum {
  line: DrawingLine;
  index: number;
  point1: DrawingPoint;
  point2: DrawingPoint;
}

/**
 * One drawn point: a coordinate pair in data space. `line` is back-linked to
 * the owning line at draw time (see _redraw), which the point-box drag filter
 * and drag handler read.
 */
export type DrawingPoint = [number, number] & { line?: DrawingLine };

/** One drawn line: a polyline in data coordinates plus its styling. */
export interface DrawingLine {
  type: string;
  i: number;
  id: number;
  points: DrawingPoint[];
  color?: string | null;
  width?: number;
  fill?: string;
  opacity?: number;
  fib?: { v: number; c: string };
  text?: string;
  size?: number;
  move?: boolean;
  movePoints?: boolean;
  labels?: DrawingLabel[];
  /** The d3 selection of this line's <path>, set at draw time (see _redraw). */
  elem?: d3.Selection<SVGPathElement, DrawingLine, SVGElement, unknown>;
  [key: string]: unknown;
}

/** One pane's drawing: the lines drawn over that pane. */
export interface DrawingPaneData {
  lines: DrawingLine[];
}

/**
 * The accessor functions a drawing label is built from. `rulerLabels`,
 * `fibLabels` and `textLabels` return these; the owning `DrawingLine` and the
 * label's position within it are attached later, when `_redraw` binds the data.
 */
export interface DrawingLabelTemplate {
  coordinates(d: DrawingLabelDatum): [number, number];
  text(d: DrawingLabelDatum): string | number;
  color?(d: DrawingLabelDatum): string;
  fontSize?(d: DrawingLabelDatum): string;
}

/**
 * The datum shape the drawing label accessors receive. At runtime this is the
 * template object itself, mutated in `_redraw` to carry `line`, `index` and
 * `bbox`.
 */
export interface DrawingLabelDatum extends DrawingLabelTemplate {
  /** Set before the datum reaches d3; see the flatMap in `_redraw`. */
  line: DrawingLine;
  /** Position of this label within its line's `labels`, set alongside `line`. */
  index: number;
  /**
   * Pixel size of the rendered label, measured in `_redraw` after the text is
   * bound. Absent on a datum that has not been laid out yet.
   */
  bbox?: { width: number; height: number };
}

/** One positioned drawing label. Same shape as its datum. */
export type DrawingLabel = DrawingLabelDatum;

/**
 * Turns the accessor-only objects returned by `rulerLabels`/`fibLabels`/
 * `textLabels` into the datum shape d3 binds, by supplying the two fields the
 * factories cannot know: the owning line and the label's position within it.
 */
export function bindLabels(
  line: DrawingLine,
  templates: DrawingLabelTemplate[],
): DrawingLabelDatum[] {
  return templates.map((template, index) => ({
    ...template,
    line,
    index,
  }));
}

/**
 * The chart surface DrawingHandler reads and writes. Declaring the fields it
 * actually touches keeps d3 selection generics resolvable; a plain
 * `ChartContext` (whose index signature is `any`) would erase them.
 */
export interface DrawingChart {
  elementId: string;
  drawingData: DrawingPaneData[];
  drawingCanvases: Array<d3.Selection<SVGElement, unknown, null, undefined>>;
  d3ChartSvgEls: Array<d3.Selection<SVGElement, unknown, null, undefined>>;
  d3ContainerEl: d3.Selection<HTMLElement, unknown, null, undefined>;
  controlsEl: d3.Selection<HTMLElement, unknown, null, undefined>;
  panes: unknown[];
  xScale: ChartScale;
  yAxes: Array<Record<string, { scale: ChartScale }>>;
  firstAxisKey: string[];
  yAxesDivision: Record<string, number>;
  yAxesPrecision: Record<string, number>;
  history: Array<{ remove: () => void }>;
  drawingDrags: Array<d3.DragBehavior<Element, unknown, unknown>>;
  customTickDateFormater: CustomTickDateFormatter;
  dataProvider: DataProvider;
  [key: string]: unknown;
}

export class DrawingHandler {
  static fibs = [
    { v: 0, c: "#338e3f" },
    { v: 0.236, c: "#4c984d" },
    { v: 0.382, c: "#a5bc47" },
    { v: 0.5, c: "#f5cd30" },
    { v: 0.618, c: "#efb83a" },
    { v: 0.786, c: "#e29b41" },
    { v: 0.886, c: "#ce6023" },
    { v: 1.0, c: "#c5291d" },
    { v: 1.272, c: "#ce6023" },
    { v: 1.414, c: "#e29b41" },
    { v: 1.618, c: "#efb83a" },
    { v: 2.0, c: "#f5cd30" },
    { v: 2.24, c: "#a5bc47" },
    { v: 2.618, c: "#4c984d" },
    { v: 3.618, c: "#338e3f" },
    { v: 4.236, c: "#338e3f" },
  ];

  private chart: DrawingChart;
  // `active` and `activeTool` are read by DrawPicker through its structural
  // `DrawingHandlerLike`, so they stay public as they were before the
  // migration.
  active: boolean;
  private activeColor: string | null;
  private activeWidth: number;
  private activeText: string | null;
  activeTool: DrawTool | null;
  private activeLine: DrawingLine | null;
  private activeLines: DrawingLine[] | null;
  private initialPoint: [number, number] | null;
  private lineId: number;
  private _win: PopupWindow | null;
  private renderLine: d3.Line<[number, number]>;
  private boundHandleKeyDown: (event: KeyboardEvent) => void;

  constructor(chart: DrawingChart) {
    this.chart = chart;

    this.active = false;
    this.activeColor = "#00ffff";
    this.activeWidth = 2;
    this.activeText = null;
    this.activeTool = null;
    this.activeLine = null;
    this.activeLines = null;
    this.initialPoint = null;
    this._win = null;
    this.lineId = 0;

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        // Redraw all panes once to render labels with correct metrics
        if (this.chart && this.chart.panes) {
          for (let pi = 0; pi < this.chart.panes.length; pi++) {
            if (this.chart.drawingCanvases && this.chart.drawingCanvases[pi]) {
              this._redraw(pi, null);
            }
          }
        }
      });
    }

    this.renderLine = d3
      .line<[number, number]>()
      .x((d) => {
        return d[0];
      })
      .y((d) => {
        return d[1];
      })
      .curve(d3.curveLinear);

    this.boundHandleKeyDown = this.handleKeyDown.bind(this);
    document.addEventListener("keydown", this.boundHandleKeyDown);
  }

  handleKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && this.active) {
      this._toggle(this.activeTool ?? null);
    }
  }

  rulerLabels(i: number, xScale: ChartScale & { invert(value: number): number }, yScale: ChartScale & { invert(value: number): number }): DrawingLabelTemplate[] {
    const that = this;
    return [
      {
        // left date
        coordinates: (d: DrawingLabelDatum) => {
          if (d.line.points.length < 2) {
            return [0, 0];
          }
          const xShift = xScale(0) + (d.bbox?.width ?? 0) / 2;
          let yShift =
            (d.line.points[1][1] - d.line.points[3][1]) / 2 -
            yScale.invert(yScale(0) + (d.bbox?.height ?? 0) / 2);
          const p = d.line.points[0];
          return [p[0] - xScale.invert(xShift), p[1] - yShift];
        },
        text: (d: DrawingLabelDatum) => {
          let text;
          if (d.line.points.length) {
            const x = d.line.points[0][0];

            text = that.chart.customTickDateFormater
              .datumFormat(Math.round(x), 0, [null])
              .trim();
          }
          return text ? text : "";
        },
      },
      {
        // right date
        coordinates: (d: DrawingLabelDatum) => {
          if (d.line.points.length < 2) {
            return [0, 0];
          }
          const xShift = xScale(0) + (d.bbox?.width ?? 0) / 2;
          let yShift =
            (d.line.points[1][1] - d.line.points[3][1]) / 2 -
            yScale.invert(yScale(0) + (d.bbox?.height ?? 0) / 2);
          const p = d.line.points[1];
          return [p[0] - xScale.invert(xShift), p[1] - yShift];
        },
        text: (d: DrawingLabelDatum) => {
          if (d.line.points.length >= 2) {
            const data = that.chart.dataProvider.data ?? [];
            const xPrev = Math.round(d.line.points[0][0]);
            const x = Math.round(d.line.points[1][0]);
            const xPrevDate = data[xPrev]?._dateObj;
            const xDate = data[x]?._dateObj;

            if (xPrevDate != null && xDate != null) {
              const diff = Utils.secondsToDhms(
                Math.abs((xPrevDate.getTime() - xDate.getTime()) / 1000),
              );

              const text = that.chart.customTickDateFormater
                .datumFormat(Math.round(x), 1, [xPrev, x])
                .trim();
              return `${text} (${diff})`;
            }
          }
          return "";
        },
      },
      {
        // from value
        coordinates: (d: DrawingLabelDatum) => {
          if (d.line.points.length < 2) {
            return [0, 0];
          }
          const xShift =
            (d.line.points[1][0] - d.line.points[0][0]) / 2 -
            xScale.invert(xScale(0) + (d.bbox?.width ?? 0) / 2);
          const yShift =
            d.line.points[0][1] > d.line.points[3][1]
              ? yScale.invert(yScale(0) + (d.bbox?.height ?? 0) / 2)
              : 0;
          const p = d.line.points[0];

          return [p[0] + xShift, p[1] + yShift];
        },
        text: (d: DrawingLabelDatum) => {
          if (d.line.points.length < 2) {
            return "";
          }
          const division = that.chart.yAxesDivision[that.chart.firstAxisKey[i]];
          const precision =
            that.chart.yAxesPrecision[that.chart.firstAxisKey[i]];
          const value = this.chart.dataProvider.preciseMultiply(
            d.line.points[1][1],
            division,
          );
          return Utils.formatFloat(value, precision);
        },
      },
      {
        // to value
        coordinates: (d: DrawingLabelDatum) => {
          if (d.line.points.length < 2) {
            return [0, 0];
          }
          const p = d.line.points[3];
          const xShift =
            (d.line.points[1][0] - d.line.points[0][0]) / 2 -
            xScale.invert(xScale(0) + (d.bbox?.width ?? 0) / 2);
          const yShift =
            d.line.points[0][1] < d.line.points[3][1]
              ? yScale.invert(yScale(0) + (d.bbox?.height ?? 0) / 2)
              : 0;
          return [p[0] + xShift, p[1] + yShift];
        },
        text: (d: DrawingLabelDatum) => {
          if (d.line.points.length < 2) {
            return "";
          }
          const division = that.chart.yAxesDivision[that.chart.firstAxisKey[i]];
          const precision =
            that.chart.yAxesPrecision[that.chart.firstAxisKey[i]];
          const value = this.chart.dataProvider.preciseMultiply(
            d.line.points[2][1],
            division,
          );

          const xPrev = this.chart.dataProvider.preciseMultiply(
            d.line.points[0][1],
            division,
          );
          const x = value;

          const diff = Utils.formatFloat(Math.abs(xPrev - x), precision);
          const diffpercent = Utils.formatFloat(Utils.getChange(xPrev, x), 2);

          const text = Utils.formatFloat(value, precision);

          return `${text} (${diffpercent}%, ${xPrev - x < 0 ? "+" : "-"}${diff})`;
        },
      },
    ];
  }

  fibLabels(i: number, xScale: ChartScale, yScale: ChartScale & { invert(value: number): number }): DrawingLabelTemplate[] {
    void i;
    void xScale;
    return [
      {
        coordinates: (d: DrawingLabelDatum) => {
          const p = d.line.points[0];
          return [p[0], p[1] + yScale.invert(yScale(0) + (d.bbox?.height ?? 0) / 2)];
        },
        text: (d: DrawingLabelDatum) => {
          return d.line.fib?.v ?? 0;
        },
      },
    ];
  }

  textLabels(i: number, xScale: ChartScale, yScale: ChartScale & { invert(value: number): number }): DrawingLabelTemplate[] {
    void i;
    void xScale;
    void yScale;
    return [
      {
        coordinates: (d: DrawingLabelDatum) => {
          const p = d.line.points[0];
          return p;
        },
        text: (d: DrawingLabelDatum) => {
          return d.line.text ?? "";
        },
        color: (d: DrawingLabelDatum) => {
          return d.line.color ?? "";
        },
        fontSize: (d: DrawingLabelDatum) => {
          return `${d.line.size}pt`;
        },
      },
    ];
  }

  create(i: number): void {
    if (!this.chart.drawingData[i]) {
      this.chart.drawingData[i] = {
        lines: [],
      };
    }

    this.chart.drawingCanvases[i] = this.chart.d3ChartSvgEls[i]
      .append<SVGGElement>("g")
      .attr("class", "drawing")
      .attr("pointer-events", "all")
      .style("cursor", "crosshair")
      .style("touch-action", "none") as unknown as d3.Selection<
      SVGElement,
      unknown,
      null,
      undefined
    >;

    this.chart.drawingCanvases[i]
      .append<SVGRectElement>("rect")
      // .attr('width', this.chart.paneWidth)
      // .attr('height', this.chart.paneHeights[i])
      .attr("width", 1920 * 2)
      .attr("height", 1080 * 2)
      .attr("fill", "none")
      .attr("pointer-events", "all")
      .style("touch-action", "none");

    // Ensure an initial redraw after fonts load so label bboxes are correct
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => this._redraw(i, null));
    }
  }

  disableInteractions(i: number): void {
    if (this.chart.drawingCanvases[i]) {
      this.chart.drawingCanvases[i].on("drag", null);
      this.chart.drawingCanvases[i].on("click", null);
      this.chart.drawingCanvases[i].on("mousemove", null);
    }
  }

  enableInteractions(i: number): void {
    const that = this;

    const xScale = this.chart.xScale;
    const yScale = this.chart.yAxes[i][this.chart.firstAxisKey[i]].scale;

    const rm = (i: number, linesToRemove: DrawingLine[]) => {
      return () => {
        for (let j = 0; j < linesToRemove.length; j++) {
          const _lines = this.chart.drawingData[i].lines;
          const index = _lines.indexOf(linesToRemove[j]);
          if (index > -1) {
            // only splice array when item is found
            _lines.splice(index, 1); // 2nd parameter means remove one item only
          }
        }
        this._redraw(i, null);
      };
    };

    this.chart.drawingDrags[i] = d3
      .drag<Element, unknown, unknown>()
      .on("start", () => {
        if (this.activeTool === "brush") {
          this.activeLine = {
            type: "brush",
            i,
            id: this.lineId++,
            points: [],
            color: this.activeColor,
            width: this.activeWidth,
            labels: [],
            movePoints: false,
            move: true,
          };
          this.chart.drawingData[i].lines.push(this.activeLine);
          this.chart.history.push({ remove: rm(i, [this.activeLine]) });
          return this._redraw(i, this.activeLine);
        }
      })
      .on("drag", function (event: D3DragEvent<Element, unknown, unknown>) {
        if (that.activeTool !== "brush") {
          return;
        }
        const sourceEvent = event.sourceEvent as TouchEvent | MouseEvent;
        const coordinates =
          "touches" in sourceEvent && sourceEvent.touches.length
            ? d3.pointer(sourceEvent.touches[0], this)
            : d3.pointer(sourceEvent, this);
        const dataCoordinates: [number, number] = [
          that.chart.xScale.invert(coordinates[0]),
          that.chart.yAxes[i][that.chart.firstAxisKey[i]].scale.invert(
            coordinates[1],
          ),
        ];
        that.activeLine?.points.push(dataCoordinates);
        return that._redraw(i, that.activeLine);
      })
      .on("end", () => {
        if (this.activeTool === "brush") {
          if (this.activeLine?.points.length === 0) {
            this.chart.drawingData[i].lines.pop();
          }
          this.activeLine = null;
        }
      });

    this.chart.drawingCanvases[i]
      .on("click", function (this: SVGElement, event: MouseEvent) {
        let coordinates = d3.pointer(event, this);
        coordinates = [
          that.chart.xScale.invert(coordinates[0]),
          that.chart.yAxes[i][that.chart.firstAxisKey[i]].scale.invert(
            coordinates[1],
          ),
        ];

        if (["horizontal-line"].includes(that.activeTool ?? "")) {
          const line: DrawingLine = {
            type: "horizontal-line",
            i,
            id: that.lineId++,
            points: [
              [-1000000, coordinates[1]],
              [1000000, coordinates[1]],
            ],
            color: that.activeColor,
            width: that.activeWidth,
            labels: [],
            movePoints: false,
            move: true,
          };
          that.chart.drawingData[i].lines.push(line);
          that.chart.history.push({ remove: rm(i, [line]) });
          return that._redraw(i, line);
        }
        if (["vertical-line"].includes(that.activeTool ?? "")) {
          const line: DrawingLine = {
            type: "vertical-line",
            i,
            id: that.lineId++,
            points: [
              [coordinates[0], -1000000],
              [coordinates[0], 1000000],
            ],
            color: that.activeColor,
            width: that.activeWidth,
            labels: [],
            movePoints: false,
            move: true,
          };
          that.chart.drawingData[i].lines.push(line);
          that.chart.history.push({ remove: rm(i, [line]) });
          return that._redraw(i, line);
        }
        if (["line"].includes(that.activeTool ?? "")) {
          if (!that.activeLine) {
            that.activeLine = {
              type: "line",
              i,
              id: that.lineId++,
              points: [coordinates],
              color: that.activeColor,
              width: that.activeWidth,
              labels: [],
              movePoints: true,
              move: true,
            };
            that.chart.drawingData[i].lines.push(that.activeLine);
            that.chart.history.push({ remove: rm(i, [that.activeLine]) });
          } else {
            that.activeLine.points[1] = coordinates;

            if (that.activeLine.points.length === 0) {
              that.chart.drawingData[i].lines.pop();
            }
            that.activeLine = null;
          }
        }
        if (["ruler"].includes(that.activeTool ?? "")) {
          if (!that.activeLine) {
            that.activeLine = {
              type: "ruler",
              i,
              id: that.lineId++,
              points: [coordinates],
              color: "#888888",
              width: that.activeWidth,
              fill: "#888888",
              opacity: 0.5,
              labels: [],
              movePoints: false,
              move: true,
            };
            that.activeLine.labels = bindLabels(
              that.activeLine,
              that.rulerLabels(i, xScale, yScale),
            );
            that.chart.drawingData[i].lines.push(that.activeLine);

            that.chart.history.push({ remove: rm(i, [that.activeLine]) });
          } else {
            const p1 = that.activeLine.points[0];
            const p2 = coordinates;
            that.activeLine.points[1] = [p2[0], p1[1]];
            that.activeLine.points[2] = [p2[0], p2[1]];
            that.activeLine.points[3] = [p1[0], p2[1]];
            that.activeLine.points[4] = [p1[0], p1[1]];

            if (that.activeLine.points.length === 0) {
              that.chart.drawingData[i].lines.pop();
            }
            that.activeLine = null;
          }
        }

        if (["fib"].includes(that.activeTool ?? "")) {
          if (!that.activeLines) {
            that.initialPoint = coordinates;
            that.activeLines = [];
            for (let j = 0; j < DrawingHandler.fibs.length; j++) {
              const f = DrawingHandler.fibs[j];
              that.activeLines[j] = {
                type: "fib",
                i,
                id: that.lineId++,
                points: [
                  [0, 0],
                  [0, 0],
                ],
                color: f.c,
                width: 1,
                fill: f.c,
                opacity: 1,
                fib: f,
                labels: [],
                movePoints: false,
                move: false,
              };
              that.activeLines[j].labels = bindLabels(
                that.activeLines[j],
                that.fibLabels(i, xScale, yScale),
              );
              that.chart.drawingData[i].lines.push(that.activeLines[j]);
            }
            that.chart.history.push({ remove: rm(i, that.activeLines) });
            return that._redraw(i, that.activeLines);
          } else {
            that.initialPoint = null;
            that.activeLines = null;
          }
        }
        if (["text"].includes(that.activeTool ?? "")) {
          const w = Math.round(
            Utils.getTextWidth(
              that.activeText ?? "",
              `${that.activeWidth}px sans-serif`,
            ),
          );
          const h = Math.round(
            Utils.getTextHeight(
              that.activeText ?? "",
              `${that.activeWidth}px sans-serif`,
            ),
          );
          const line = JSON.parse(
            JSON.stringify({
              type: "text",
              text: that.activeText ?? "",
              color: that.activeColor,
              size: that.activeWidth,
              i,
              id: that.lineId++,
              points: [
                coordinates,
                [coordinates[0] + w, coordinates[1]],
                [coordinates[0] + w, coordinates[1] + h],
                [coordinates[0], coordinates[1] + h],
                coordinates,
              ],
              width: 10,
              opacity: 0.01,
              movePoints: false,
              move: true,
            }),
          );
          line.labels = that.textLabels(i, xScale, yScale);

          that.chart.drawingData[i].lines.push(line);
          that.chart.history.push({ remove: rm(i, [line]) });
          that._redraw(i, line);

          that.activeWidth = 1; // revert
          that.activeText = null; // revert
          return that._toggle("text");
        }
        return that._redraw(i, that.activeLine);
      })
      .on("mousemove", function (this: SVGElement, event: MouseEvent) {
        let coordinates = d3.pointer(event, this);
        coordinates = [
          that.chart.xScale.invert(coordinates[0]),
          that.chart.yAxes[i][that.chart.firstAxisKey[i]].scale.invert(
            coordinates[1],
          ),
        ];
        if (that.activeLine && ["line"].includes(that.activeTool ?? "")) {
          that.activeLine.points[1] = coordinates;
        }
        if (that.activeLine && ["ruler"].includes(that.activeTool ?? "")) {
          const p1 = that.activeLine.points[0];
          const p2 = coordinates;
          that.activeLine.points[1] = [p2[0], p1[1]];
          that.activeLine.points[2] = [p2[0], p2[1]];
          that.activeLine.points[3] = [p1[0], p2[1]];
          that.activeLine.points[4] = [p1[0], p1[1]];
        }

        if (
          that.initialPoint &&
          that.activeLines &&
          ["fib"].includes(that.activeTool ?? "")
        ) {
          const x =
            that.initialPoint[0] < coordinates[0]
              ? that.initialPoint[0]
              : coordinates[0];
          const diff = coordinates[1] - that.initialPoint[1];

          for (let j = 0; j < DrawingHandler.fibs.length; j++) {
            const f = DrawingHandler.fibs[j];
            const val = coordinates[1] - f.v * diff;
            that.activeLines[j].points[0] = [x, val];
            that.activeLines[j].points[1] = [1000000, val];
          }

          return that._redraw(i, that.activeLines);
        }
        return that._redraw(i, that.activeLine);
      });
  }

  toggle(tool: DrawTool): void {
    if (this.activeTool === tool) {
      return this._toggle(this.activeTool ?? null);
    }
    if (this.active) {
      // first disable, then activate `tool`
      this._toggle(this.activeTool ?? null);
    }

    if (["ruler", "fib"].includes(tool)) {
      this._toggle(tool);
    }

    if (["text"].includes(tool)) {
      new Renderer(this.chart).render(
        "text",
        { self: this, title: "Settings", tool },
        (content) => {
          this._win = new PopupWindow(this.chart.elementId, 350);
          this._win.render(content);

          this.chart.d3ContainerEl
            .selectAll<HTMLElement, unknown>("div.line-color")
            .each(function (this: HTMLElement) {
              new ColorPicker(null, this);
            });

          const textInput = this.chart.d3ContainerEl
            .select<HTMLInputElement>("input.text")
            .node();
          textInput?.focus();
        },
      );
    }

    if (["line", "horizontal-line", "vertical-line", "brush"].includes(tool)) {
      new Renderer(this.chart).render(
        "line",
        { self: this, title: "Settings", tool },
        (content) => {
          this._win = new PopupWindow(this.chart.elementId, 250);
          this._win.render(content);

          this.chart.d3ContainerEl
            .selectAll<HTMLElement, unknown>("div.line-color")
            .each(function (this: HTMLElement) {
              new ColorPicker(null, this);
            });
        },
      );
    }
  }

  /**
   * `value` of a form control inside the drawing popup. d3's `.node()` is
   * typed `Document | Element | EnterElement | Window`, so the control type
   * has to be narrowed before the DOM property is readable.
   */
  private _nodeInputValue(selector: string): string {
    const node = this.chart.d3ContainerEl.select(selector).node();
    return node instanceof HTMLInputElement || node instanceof HTMLSelectElement
      ? node.value
      : "";
  }

  _toggle(tool: DrawTool | null): void {
    if (this._win) {
      try {
        this.activeColor = this.chart.d3ContainerEl
          .select("div.line-color")
          .attr("data-value");
      } catch (e) {
        this.activeColor = null;
      }
      try {
        this.activeWidth = parseInt(
          this._nodeInputValue("select.line-width"),
        );
      } catch (e) {
        this.activeWidth = 1;
      }
      try {
        this.activeText = this._nodeInputValue("input.text") || null;
      } catch (e) {
        this.activeText = null;
      }

      this._win.closePopup();
      this._win = null;
    }

    this.active = !this.active;

    if (this.active) {
      this.activeTool = tool ?? null;
    } else {
      this.activeTool = null;
    }

    const icon = this.chart.controlsEl.select(`.${tool}-icon`);
    if (this.active) {
      icon.attr("class", `icon ${tool}-icon active`);

      for (let i = 0; i < this.chart.panes.length; i++) {
        this.chart.drawingCanvases[i].raise();
        this.chart.drawingCanvases[i].select("rect").raise();
      }
    } else {
      icon.attr("class", `icon ${tool}-icon`);
    }

    for (let i = 0; i < this.chart.panes.length; i++) {
      this.chart.drawingCanvases[i].call(
        this.chart.drawingDrags[i].filter(() => this.active) as unknown as (
          selection: d3.Selection<SVGElement, unknown, null, undefined>,
        ) => void,
      );
    }
  }

  setMaxId(): void {
    let maxId = 0;

    for (let i = 0; i < this.chart.panes.length; i++) {
      for (let j = 0; j < this.chart.drawingData[i].lines.length; j++) {
        if (this.chart.drawingData[i].lines[j].id > maxId) {
          maxId = this.chart.drawingData[i].lines[j].id;
        }
      }
    }

    this.lineId = maxId + 1;
  }

  shift(s: number): void {
    for (let i = 0; i < this.chart.panes.length; i++) {
      for (let j = 0; j < this.chart.drawingData[i].lines.length; j++) {
        for (
          let k = 0;
          k < this.chart.drawingData[i].lines[j].points.length;
          k++
        ) {
          this.chart.drawingData[i].lines[j].points[k][0] += s;
        }
      }
      // this._redraw(i, this.chart.drawingData[i].lines)
    }
  }

  _redraw(i: number, specificLines: DrawingLine[] | DrawingLine | null): void {
    if (!this.chart.drawingCanvases[i]) {
      // DOM not yet created
      return;
    }
    const that = this;

    const x = this.chart.xScale;
    const y = this.chart.yAxes[i][this.chart.firstAxisKey[i]].scale;

    const linesUpdate: d3.Selection<SVGPathElement, DrawingLine, SVGElement, unknown> =
      this.chart.drawingCanvases[i]
        .selectAll<SVGPathElement, DrawingLine>(".line")
        .data(this.chart.drawingData[i].lines, (d: DrawingLine) => d.id);

    const linesEnter: d3.Selection<SVGPathElement, DrawingLine, SVGElement, unknown> =
      linesUpdate
        .enter()
        .append<SVGPathElement>("path")
        .attr("class", "line")
        .attr("vector-effect", "non-scaling-stroke")
        .attr("stroke-width", (d: DrawingLine) => String(d.width))
        .attr("stroke", (d: DrawingLine) => d.color ?? "")
        .attr("fill", (d: DrawingLine) => d.fill ?? "none")
        .attr("opacity", (d: DrawingLine) => String(d.opacity ?? 1.0))
        .attr("stroke-opacity", (d: DrawingLine) => String(d.opacity ?? 1.0))
        .attr("fill-opacity", (d: DrawingLine) => String(d.opacity ?? 1.0))
        .each(function (this: SVGPathElement, d: DrawingLine) {
          d.elem = d3.select<SVGPathElement, DrawingLine>(this) as unknown as d3.Selection<
            SVGPathElement,
            DrawingLine,
            SVGElement,
            unknown
          >;
        });

    const linesMerge = linesUpdate.merge(linesEnter);

    if (specificLines) {
      if (Array.isArray(specificLines)) {
        specificLines.forEach((specificLine) => {
          specificLine.elem!.attr("d", (d) =>
            that.renderLine(
              d.points.map((point) => [x(point[0]), y(point[1])]),
            ),
          );
        });
      } else {
        specificLines.elem!.attr("d", (d) =>
          that.renderLine(d.points.map((point) => [x(point[0]), y(point[1])])),
        );
      }
    } else {
      linesMerge.attr("d", (d) => {
        return that.renderLine(
          d.points.map((point) => [x(point[0]), y(point[1])]),
        );
      });
    }

    linesUpdate.exit().remove();

    // Adding draggable boxes
    const boxSize = 15;
    const points: d3.Selection<SVGRectElement, DrawingPoint, SVGElement, unknown> =
      this.chart.drawingCanvases[i]
        .selectAll<SVGRectElement, DrawingPoint>(".point-box")
        .data(
          this.chart.drawingData[i].lines.flatMap((line: DrawingLine) => {
            line.points.forEach((point: DrawingPoint) => {
              point.line = line;
            });
            return line.points;
          }),
          (d: DrawingPoint, j: number) => `${d[0]}-${d[1]}-${j}`,
        );

    points
      .enter()
      .append<SVGRectElement>("rect")
      .attr("class", "point-box")
      .attr("width", boxSize)
      .attr("height", boxSize)
      .attr("fill", "transparent")
      // .attr('stroke', 'blue')
      // .attr('stroke-width', 1)
      .attr("rx", 5) // Optional: rounded corners
      .attr("ry", 5) // Optional: rounded corners
      .call(
        d3
          .drag<SVGRectElement, DrawingPoint>()
          .filter(function (this: SVGRectElement, _event: MouseEvent, d: DrawingPoint) {
            return d.line?.movePoints === true;
          })
          .on("drag", function (event: D3DragEvent<SVGRectElement, DrawingPoint, DrawingPoint>, d: DrawingPoint) {
            d[0] = x.invert(event.x);
            d[1] = y.invert(event.y);
            that._redraw(i, d.line!); // Redraw to update lines
          }),
      );

    points
      .merge(points.enter().append("rect"))
      .attr("class", "point-box")
      .attr("width", boxSize)
      .attr("height", boxSize)
      .attr("fill", "transparent")
      .attr("rx", 5)
      .attr("ry", 5)
      .attr("x", (d: DrawingPoint) => x(d[0]) - boxSize / 2)
      .attr("y", (d: DrawingPoint) => y(d[1]) - boxSize / 2);

    points.exit().remove();

    // Adding draggable lines
    const lineRectHeight = 15;
    const allLineRects: d3.Selection<SVGRectElement, LineRectDatum, SVGElement, unknown> =
      this.chart.drawingCanvases[i]
        .selectAll<SVGRectElement, LineRectDatum>(".line-rect")
        .data(
          this.chart.drawingData[i].lines.flatMap((line: DrawingLine) => {
            return line.points.slice(0, -1).map((point: DrawingPoint, index: number) => ({
              line,
              index,
              point1: point,
              point2: line.points[index + 1]!,
            }));
          }),
          (d: LineRectDatum) => `${d.line.id}-${d.index}`,
        );

    const lineRectsEnter = allLineRects
      .enter()
      .append<SVGRectElement>("rect")
      .attr("class", "line-rect")
      .attr("fill", "transparent")
      // .attr('stroke', 'blue')
      // .attr('stroke-width', 1)
      .call(
        d3
          .drag<SVGRectElement, LineRectDatum>()
          .filter(function (this: SVGRectElement, _event: MouseEvent, d: LineRectDatum) {
            return d.line.move === true;
          })
          .on("drag", function (event: D3DragEvent<SVGRectElement, LineRectDatum, LineRectDatum>, d: LineRectDatum) {
            const dx = x.invert(event.dx) - x.invert(0);
            const dy = y.invert(event.dy) - y.invert(0);
            d.line.points.forEach((point: DrawingPoint) => {
              point[0] += dx;
              point[1] += dy;
            });
            that._redraw(i, d.line); // Redraw to update lines and points
          }),
      );


    lineRectsEnter
      .merge(allLineRects)
      .attr("width", (d) => {
        const x1 = x(d.point1[0]);
        const x2 = x(d.point2[0]);
        const y1 = y(d.point1[1]);
        const y2 = y(d.point2[1]);
        return Math.sqrt(Math.pow(x2 - x1, 2) + Math.pow(y2 - y1, 2));
      })
      .attr("height", lineRectHeight)
      .attr("x", (d) => {
        const x1 = x(d.point1[0]);
        const x2 = x(d.point2[0]);
        return (
          (x1 + x2) / 2 -
          Math.sqrt(
            Math.pow(x2 - x1, 2) + Math.pow(y(d.point2[1]) - y(d.point1[1]), 2),
          ) /
            2
        );
      })
      .attr("y", (d) => {
        const y1 = y(d.point1[1]);
        const y2 = y(d.point2[1]);
        return (y1 + y2) / 2 - lineRectHeight / 2;
      })
      .attr("transform", (d) => {
        const x1 = x(d.point1[0]);
        const x2 = x(d.point2[0]);
        const y1 = y(d.point1[1]);
        const y2 = y(d.point2[1]);
        const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
        return `rotate(${angle}, ${(x1 + x2) / 2}, ${(y1 + y2) / 2})`;
      })
      .each(function () {
        d3.select(this).raise(); // Bring the box to the front during redraw
      });

    allLineRects.exit().remove();

    // Label handling (updated ordering)
    const labelData: DrawingLabelDatum[] = this.chart.drawingData[i].lines.flatMap(
      (d) => {
        d.labels = d.labels ?? [];
        d.labels.forEach((label, index) => {
          label.line = d;
          label.index = index;
        });
        return d.labels;
      },
    );

    const labelsUpdate: d3.Selection<SVGGElement, DrawingLabelDatum, SVGElement, unknown> =
      this.chart.drawingCanvases[i]
        .selectAll<SVGGElement, DrawingLabelDatum>(".label-group")
        .data(labelData, (d: DrawingLabelDatum) => `${d.line.id}-${d.index}`);

    const labelEnter: d3.Selection<SVGGElement, DrawingLabelDatum, SVGElement, unknown> =
      labelsUpdate.enter().append<SVGGElement>("g").attr("class", "label-group");

    labelEnter
      .append<SVGRectElement>("rect")
      .attr("class", "label-bg")
      .attr("rx", 1)
      .attr("ry", 1);

    labelEnter
      .append<SVGTextElement>("text")
      .attr("class", "label")
      .attr("fill", (d: DrawingLabelDatum) => {
        if (d.color) {
          return d.color(d);
        } else {
          return "currentColor";
        }
      })
      .attr("font-size", (d: DrawingLabelDatum) => {
        if (d.fontSize) {
          return d.fontSize(d);
        } else {
          return `${this.chart.fontSize}px`;
        }
      });

    const labelsMerge = labelsUpdate.merge(labelEnter);

    // 1) Update text content first so getBBox measures the correct glyphs
    const ls = labelsMerge.select<SVGTextElement>(".label").text((d: DrawingLabelDatum) => d.text(d));

    // 2) Then measure bbox after text is in the DOM with correct styles
    ls.each(function (this: SVGTextElement, d: DrawingLabelDatum) {
      const bbox = this.getBBox();
      d.bbox = { width: bbox.width, height: bbox.height };
    });

    // 3) Now position background and text using the freshly measured bbox
    const labelBg = labelsMerge.select<SVGRectElement>(".label-bg");

    labelBg
      .attr("x", (d: DrawingLabelDatum) => x(d.coordinates(d)[0]) - 2)
      .attr("y", (d: DrawingLabelDatum) => y(d.coordinates(d)[1]) - (d.bbox?.height ?? 0) - 2)
      .attr("width", (d: DrawingLabelDatum) => (d.bbox?.width ?? 0) + 4)
      .attr("height", (d: DrawingLabelDatum) => (d.bbox?.height ?? 0) + 4);

    ls.attr("x", (d: DrawingLabelDatum) => x(d.coordinates(d)[0]))
      .attr("y", (d: DrawingLabelDatum) => y(d.coordinates(d)[1]))
      .each(function (this: SVGTextElement) {
        d3.select<SVGTextElement, DrawingLabelDatum>(this).raise();
      });

    labelsUpdate.exit().remove();
  }
}
