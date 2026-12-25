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

import type {
  AxisLabel,
  ChartAxis,
  ChartContext,
  ChartScale,
  TickFormatter,
} from "../types/chart";
import type {
  ChartOptions,
  DataPoint,
  SeriesColorBinding,
} from "../types/backend";
import { Utils } from "./utils";
import { CustomTickDateFormatter } from "./customtickformatter";

/**
 * Reads a tick value as a number.
 *
 * d3 hands tick formatters a number for a linear scale but the domain value
 * for other scale families; the formatters here only ever multiply it, so the
 * conversion is a single Number() rather than a cast.
 */
function numberColumn(value: unknown): number {
  return Number(value);
}

/**
 * Removes every d3 selection a lazily-built label record holds.
 *
 * The axis handler builds labels incrementally and deletes the whole record
 * when the label goes away, so teardown has to walk whichever members exist
 * rather than assume all three are present.
 */
function removeAxisLabelRecord(label: AxisLabel): void {
  label.g?.remove();
  label.bg?.remove();
  label.text?.remove();
}

/**
 * Removes the chart's hover label for one axis, if it is drawn.
 *
 * `key` names the ChartContext member holding the record ("xAxisLabel"); the
 * record is deleted from the chart once its elements are gone.
 */
function removeAxisLabel(chart: ChartContext, key: "xAxisLabel"): void {
  const label = chart[key];
  if (label) {
    removeAxisLabelRecord(label);
  }
  delete chart[key];
}

/**
 * Resolves a series colour binding to the colour to paint one row.
 *
 * A candlestick binding carries a bullish and a bearish colour plus the two
 * data keys the direction test reads; anything else carries a single colour.
 */
function bindingColor(binding: SeriesColorBinding | undefined) {
  return (d: DataPoint): string => {
    if (!binding) {
      return "";
    }
    if (binding.bullish && binding.bearish) {
      const openKey = binding.open ?? "";
      const closeKey = binding.close ?? "";
      return numberColumn(d[openKey]) < numberColumn(d[closeKey])
        ? binding.bullish
        : binding.bearish;
    }
    return binding.color ?? "";
  };
}

export class AxisHandler {
  private chart: ChartContext;

  constructor(chart: ChartContext) {
    this.chart = chart;
  }

  configureXAxis(_options?: ChartOptions): void {
    const container = this.chart.d3ContainerEl;
    if (!container) {
      return;
    }
    const xAxisGridPosition = this.chart.xAxisGridPosition ?? [1, 1];
    this.chart.xAxisEl = container
      .append("div")
      .attr("class", "x-axis interactive")
      .style("grid-column", String(xAxisGridPosition[0]))
      .style("grid-row", String(xAxisGridPosition[1])) as unknown as d3.Selection<
      HTMLElement,
      unknown,
      null,
      undefined
    >;

    const data = this.chart.dataProvider.data ?? [];
    let xExtent: [number, number];
    const zoomStart = this.chart.initialZoom?.start;
    const zoomEnd = this.chart.initialZoom?.end;
    if (zoomStart && zoomEnd) {
      xExtent = [
        this.chart.dataProvider.dateToIndexMap.get(zoomStart) ?? 0,
        this.chart.dataProvider.dateToIndexMap.get(zoomEnd) ?? data.length - 1,
      ];
    } else {
      xExtent = [
        Math.max(0, data.length - (this.chart.visiblePoints ?? 0)),
        data.length - 1,
      ];
      const unitsPerPixel = (xExtent[1] - xExtent[0]) / this.chart.paneWidth;
      xExtent[1] += unitsPerPixel * (this.chart.paddingPixels ?? 0);
    }
    this.chart.xScale = d3
      .scaleLinear()
      .domain(xExtent)
      .range([0, this.chart.paneWidth]) as ChartScale;
    this.chart.xAxis = fc.axisBottom(this.chart.xScale);

    this.chart.xAxisSvg = this.chart.xAxisEl
      .append("svg")
      .attr("width", this.chart.paneWidth)
      .attr("height", this.chart.xAxisHeight ?? 0) as unknown as d3.Selection<
      SVGSVGElement,
      unknown,
      null,
      undefined
    >;

    this.chart.xAxisSvg.style("font-size", `${this.chart.fontSize}px`);

    this.chart.customTickDateFormater = new CustomTickDateFormatter(
      this.chart.xAxis,
      0, // timezone
      this.chart.dataProvider,
      this.chart.dataProvider.interval ?? "1h",
      [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
      ],
      ["Sun", "Mon", "Tue", "Wen", "Thu", "Fri", "Sat"],
      undefined,
      (text) => {
        return Utils.getTextWidth(text, `${this.chart.fontSize}px sans-serif`);
      },
    );
    this.chart.xAxis
      .ticks(this.getXTicks(this.chart.paneWidth))
      .tickFormat(
        this.chart.customTickDateFormater.datumFormat as unknown as Parameters<
          ReturnType<typeof fc.axisBottom>["tickFormat"]
        >[0],
      );
  }

  configureYAxes(i: number): void {
    const pane = this.chart.panes[i]!;
    this.chart.firstAxisKey[i] = pane.yAxes[0]!.key;
    this.chart.yAxes[i] = {};
    this.chart.yAxesSvg[i] = {};

    for (let j = 0; j < pane.yAxes.length; j++) {
      const yAxis = pane.yAxes[j]!;

      // The d3 scale is built in its own type so d3.axisRight/axisLeft accept
      // it without a cast; the chart stores the narrowed ChartScale view.
      const d3Scale =
        yAxis.type === "log" ? d3.scaleLog() : d3.scaleLinear();
      const scale = d3Scale as unknown as ChartScale;

      this.chart.yAxes[i]![yAxis.key] = {
        meta: yAxis,
        scale: scale,
        axis:
          yAxis.orient === "right"
            ? d3.axisRight(d3Scale)
            : d3.axisLeft(d3Scale),
      };

      let h = this.chart.paneHeights[i]!;
      if (yAxis.height && yAxis.position === "bottom") {
        h *= yAxis.height / 100;
      }

      this.chart.yAxes[i]![yAxis.key]!.axis.ticks(this.getYTicks(h));

      if (yAxis.tickFormat === "si") {
        const tick3s = d3.format(".3s");
        const fmt = (key: string): TickFormatter => (d) => {
          return tick3s(
            this.chart.dataProvider.preciseMultiply(
              numberColumn(d),
              this.chart.yAxesDivision[key]!,
            ),
          );
        };
        this.chart.yAxes[i]![yAxis.key]!.axis.tickFormat(fmt(yAxis.key));
      } else {
        const fmt = (key: string): TickFormatter => (d) => {
          return Utils.formatFloat(
            this.chart.dataProvider.preciseMultiply(
              numberColumn(d),
              this.chart.yAxesDivision[key]!,
            ),
            this.chart.yAxesPrecision[key]!,
          );
        };
        this.chart.yAxes[i]![yAxis.key]!.axis.tickFormat(fmt(yAxis.key));
      }

      if (!yAxis.dynamic) {
        const domain = this.chart.renderHandler?.dynamicYAxisDomain(
          i,
          pane.metadata,
          [0, this.chart.dataProvider.data?.length ?? 0],
          this.chart.yAxes[i]![yAxis.key]!,
        );
        if (domain) {
          scale.domain(domain);
        }
      }
    }

    Object.keys(this.chart.yAxes[i]!).forEach((key, j) => {
      const yAxis = this.chart.yAxes[i]![key]!;
      const gridPosition = yAxis.meta.gridPosition ?? [1, 1];

      const yAxisEl = this.chart.d3ContainerEl
        ?.append("div")
        .attr(
          "class",
          `y-axis y-axis-${Utils.toAlphanumeric(yAxis.meta.key)} y-axis-${Utils.toAlphanumeric(this.chart.panes[i]!.name)}-${Utils.toAlphanumeric(yAxis.meta.key)} ` +
            (this.chart.firstAxisKey[i] === key ? "interactive" : ""),
        )
        .style("color", yAxis.meta.color ?? "")

        .style("grid-column", gridPosition[0])
        .style("grid-row", gridPosition[1]) as unknown as d3.Selection<
        HTMLElement,
        unknown,
        null,
        undefined
      >;

      let w = 0;
      if (yAxis.meta.orient === "left") {
        w = this.chart.yAxesWidths[0]?.[j] ?? 0;
      }
      if (yAxis.meta.orient === "right") {
        w = this.chart.yAxesWidths[1]?.[j] ?? 0;
      }
      if (yAxis.meta.height && yAxis.meta.position === "bottom") {
        yAxisEl
          .style("display", "flex")
          .style("flex-direction", "column")
          .style("justify-content", "flex-end");
      }

      const svg = yAxisEl.append("svg");
      if (w) {
        svg.attr("width", w);
      }

      svg.style("font-size", `${this.chart.fontSize}px`);

      this.chart.yAxesSvg[i]![key] = svg as unknown as d3.Selection<
        SVGElement,
        unknown,
        null,
        undefined
      >;
    });
  }

  getXTicks(w: number): number {
    return Math.floor(Math.max(w / 80, 2));
  }
  getYTicks(h: number): number {
    if (h < 50) {
      return 1;
    } else if (h < 100) {
      return 2;
      // } else if (h < 150) {
      //   return 3;
    } else {
      return Math.floor(Math.max(h / 80, 3));
    }
  }

  /**
   * Draws (or removes) the hover label on the x axis showing the date under
   * the cursor. The label is rebuilt whenever the previous one is no longer
   * the axis svg's last child, which happens when the axis is re-rendered.
   */
  addXLabel(
    svg: d3.Selection<SVGElement, unknown, null, undefined>,
    mousePosition: { i?: number; position?: { x: number; y: number } } | null,
  ): void {
    const position = mousePosition?.position;
    if (position) {
      const text = this.chart.customTickDateFormater
        ?.datumFormat(
          Math.round(this.chart.xScale.invert(position.x)),
          0,
          [],
        )
        .trim();
      if (!text) {
        removeAxisLabel(this.chart, "xAxisLabel");
        return;
      }
      const margin = 8;

      if (this.chart.xAxisLabel?.g) {
        const parent = this.chart.xAxisLabel.g.node()?.parentNode;
        if (
          parent &&
          this.chart.xAxisLabel.g.node() !== parent.lastElementChild
        ) {
          removeAxisLabel(this.chart, "xAxisLabel");
        }
      }
      if (!this.chart.xAxisLabel) {
        const w = Math.round(
          Utils.getTextWidth(text, `${this.chart.fontSize}px sans-serif`),
        );
        const h = (this.chart.textHeight ?? 0) + 3;
        const g = svg.append("g").attr("class", "label");
        this.chart.xAxisLabel = { g: g, w: w };
        this.chart.xAxisLabel.bg = g
          .append("rect")
          .attr("class", "bg")
          .attr("width", w)
          .attr("height", h)
          .attr("transform", `translate(0, 0)`);
        this.chart.xAxisLabel.text = g
          .append("text")
          .attr("class", "text")
          .attr("text-anchor", "middle")
          .attr("x", w / 2)
          .attr("y", h / 2 + 5);
      }

      this.chart.xAxisLabel.g?.attr(
        "transform",
        `translate(${position.x - Math.floor((this.chart.xAxisLabel.w ?? 0) / 2)}, ${margin})`,
      );
      this.chart.xAxisLabel.text?.text(text);
    } else {
      removeAxisLabel(this.chart, "xAxisLabel");
    }
  }

  /**
   * Draws the per-data-key "last value" labels on a pane's y axis, plus the
   * crosshair value label that follows the cursor.
   */
  addYLabels(
    i: number,
    yAxis: ChartAxis,
    svg: d3.Selection<SVGElement, unknown, null, undefined>,
    mousePosition: { i?: number; position?: { x: number; y: number } } | null,
  ): void {
    const pane = this.chart.panes[i]!;
    const padding = this.chart.yAxisPadding ?? 0;
    const data = this.chart.dataProvider.data ?? [];
    for (let k = 0; k < pane.metadata.length; k++) {
      for (let l = 0; l < pane.metadata[k]!.dataKeys.length; l++) {
        const key = pane.metadata[k]!.dataKeys[l]!;
        if (!key.label) {
          continue;
        }

        const dataKey = key.dataKey;

        const lastDataPoint = data[data.length - 1];
        if (!lastDataPoint) {
          continue;
        }
        const val = lastDataPoint[dataKey];
        const valNumber = typeof val === "number" ? val : Number(val);
        if (!valNumber) {
          continue;
        }
        let valFormatted = this.yAxisFormat(yAxis.meta.tickFormat, valNumber);

        if (yAxis.meta.key === key.yAxis) {
          yAxis.labelLast ??= {};

          const existing = yAxis.labelLast[dataKey];
          if (existing?.g) {
            const parent = existing.g.node()?.parentNode;
            const children = parent?.children;
            if (
              parent &&
              children &&
              existing.g.node() !== parent.lastElementChild &&
              children.length >= 2 &&
              existing.g.node() !== children[children.length - 2]
            ) {
              removeAxisLabelRecord(existing);
              delete yAxis.labelLast[dataKey];
            }
          }

          if (!yAxis.labelLast[dataKey]) {
            const g = svg
              .append("g")
              .attr(
                "class",
                `label-last label-last-${Utils.toAlphanumeric(yAxis.meta.key)} label-last-${Utils.toAlphanumeric(dataKey)}`,
              );
            yAxis.labelLast[dataKey] = { g: g };
            yAxis.labelLast[dataKey]!.bg = g.append("rect").attr("class", "bg");
            yAxis.labelLast[dataKey]!.text = g
              .append("text")
              .attr("class", "text");
            const margin = 9;
            const textHeight = this.chart.textHeight ?? 0;

            if (yAxis.meta.orient === "right") {
              yAxis.labelLast[dataKey]!.text?.attr(
                "transform",
                `translate(${margin}, ${textHeight + 3})`,
              );
            }
            if (yAxis.meta.orient === "left") {
              const column = Number(yAxis.meta.gridPosition?.[0] ?? 1) - 1; // -1 for controls
              const w = this.chart.yAxesWidths[0]?.[column - 1] ?? 0;

              yAxis.labelLast[dataKey]!.text?.attr(
                "transform",
                `translate(${w - margin}, ${textHeight + 3})`,
              );
            }
          }

          yAxis.labelLast[dataKey]!.bg?.attr(
            "fill",
            bindingColor(key.labelBg)(lastDataPoint),
          );
          yAxis.labelLast[dataKey]!.text?.attr(
            "fill",
            bindingColor(key.labelColor)(lastDataPoint),
          );

          const textHeight = this.chart.textHeight ?? 0;
          const labelY = yAxis.scale(valNumber) - Math.floor(textHeight / 2);

          if (yAxis.meta.orient === "right") {
            yAxis.labelLast[dataKey]!.g?.attr(
              "transform",
              `translate(0, ${labelY})`,
            );
            yAxis.labelLast[dataKey]!.text?.text(valFormatted);
          }
          if (yAxis.meta.orient === "left") {
            const column = Number(yAxis.meta.gridPosition?.[0] ?? 1) - 1; // -1 for controls
            const w = this.chart.yAxesWidths[0]?.[column - 1] ?? 0;

            yAxis.labelLast[dataKey]!.g?.attr(
              "transform",
              `translate(-${w}, ${labelY})`,
            );
            yAxis.labelLast[dataKey]!.text?.text(valFormatted);
          }
        }
      }
    }

    // update crosshair labels
    const cursor = mousePosition?.position;
    if (cursor && mousePosition?.i == i) {
      if (yAxis.label?.g) {
        const parent = yAxis.label.g.node()?.parentNode;
        if (parent && yAxis.label.g.node() !== parent.lastElementChild) {
          removeAxisLabelRecord(yAxis.label);
          delete yAxis.label;
        }
      }
      if (!yAxis.label) {
        const g = svg.append("g").attr("class", "label");
        yAxis.label = { g: g };
        yAxis.label.bg = g.append("rect").attr("class", "bg");
        yAxis.label.text = g.append("text").attr("class", "text");
        const margin = 9;
        const textHeight = this.chart.textHeight ?? 0;

        if (yAxis.meta.orient === "right") {
          yAxis.label.text?.attr(
            "transform",
            `translate(${margin}, ${textHeight + 3})`,
          );
        }
        if (yAxis.meta.orient === "left") {
          const column = Number(yAxis.meta.gridPosition?.[0] ?? 1) - 1; // -1 for controls
          const w = this.chart.yAxesWidths[0]?.[column - 1] ?? 0;

          yAxis.label.text?.attr(
            "transform",
            `translate(${w - margin}, ${textHeight + 3})`,
          );
        }
      }

      const textHeight = this.chart.textHeight ?? 0;

      if (yAxis.meta.orient === "right") {
        yAxis.label.g?.attr(
          "transform",
          `translate(0, ${cursor.y - Math.floor(textHeight / 2) - 3})`,
        );

        yAxis.label.text?.text(
          this.yAxisFormat(
            yAxis.meta.tickFormat,
            yAxis.scale.invert(cursor.y),
          ),
        );
      }
      if (yAxis.meta.orient === "left") {
        const column = Number(yAxis.meta.gridPosition?.[0] ?? 1) - 1; // -1 for controls
        const w = this.chart.yAxesWidths[0]?.[column - 1] ?? 0;
        let h = cursor.y - Math.floor(textHeight / 2) - 3;
        if (yAxis.meta.height && yAxis.meta.position === "bottom") {
          h = h - (this.chart.paneHeights[i] ?? 0) * (1.0 - yAxis.meta.height / 100);
        }

        yAxis.label.g?.attr("transform", `translate(-${w}, ${h})`);

        yAxis.label.text?.text(
          this.yAxisFormat(
            yAxis.meta.tickFormat,
            yAxis.scale.invert(h + padding),
            yAxis.meta.key,
          ),
        );
      }
    } else if (yAxis.label) {
      removeAxisLabelRecord(yAxis.label);
      delete yAxis.label;
    }
  }

  /**
   * Formats a value the way the axis displays it.
   *
   * `formatter` is either the config's "si" sentinel or a function the axis
   * handler installed; both forms end up producing the same string, so the
   * union is resolved here rather than at every call site.
   */
  yAxisFormat(
    formatter: string | TickFormatter | undefined,
    value: number,
    key?: string,
  ): string {
    if (formatter === "si") {
      if (key) {
        return d3.format(".3s")(
          this.chart.dataProvider.preciseMultiply(
            value,
            this.chart.yAxesDivision[key] ?? 1,
          ),
        );
      }
      return d3.format(".3s")(value);
    }
    if (typeof formatter === "function") {
      return formatter(value, 0, []);
    }
    return String(value);
  }
}
