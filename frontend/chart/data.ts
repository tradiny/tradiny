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

import type { DataKeyConfig, DataPoint, SeriesMetadata } from "../types/backend";
import type { ChartAxis } from "../types/chart";
import type {
  FcBarSeries,
  FcCandlestickSeries,
  FcComponent,
  FcLineSeries,
  FcSelection,
} from "../vendor/d3fc/types";
import { Utils } from "./utils";

/**
 * The d3fc series component a metadata block owns. The concrete component is
 * chosen from `metadata.type` at configure time, so the union is what the
 * fluent accessors below can rely on.
 */
type Series = FcCandlestickSeries | FcBarSeries | FcLineSeries;

/**
 * The rebind surface of a vendored d3fc series. Every accessor on these
 * components is a plain mutable property on the returned object (see
 * vendor/d3fc/series/src/xyBase.js), so a caller is free to overwrite one.
 * The typed interfaces in vendor/d3fc/types.d.ts describe the fluent method
 * form; this is the write form, narrowed to the keys the chart detaches.
 */
interface FcSeriesRebindTarget {
  yScale: unknown;
}

/** A colour accessor: maps a data row to the colour to paint. */
type ColorAccessor = (d: DataPoint) => string;

/**
 * Reads one dynamic column of a data row as a number.
 *
 * Row columns are typed `unknown` (see ColumnValue in types/backend.ts)
 * because their names are only known at runtime. Reading a column here is the
 * one place that knowledge is needed: a column the backend did not send is
 * `undefined`, and `Number(undefined)` is NaN rather than a crash, which is
 * how the missing-column case already behaved.
 */
function columnAsNumber(value: unknown): number {
  return Number(value);
}

/** The chart surface this handler reads from and writes to. */
interface ChartLike {
  panes: { metadata: SeriesMetadata[] }[];
  yAxes: Array<Record<string, ChartAxis>>;
  type: "svg" | "webgl";
  xScale: { domain(): number[]; domain(d: number[]): unknown };
  dataProvider: { data: DataPoint[] | null; dataCount?: number };
  paneHeights: number[];
  series: FcComponent[];
  drawingHandler: { shift(n: number): void };
  cacheHandler: {
    buildCaches(
      dataKeys?: string[] | null,
      addedFromLeft?: number | undefined,
      addedFromRight?: number | undefined,
      shift?: number | undefined,
    ): void;
    buildCachesPartial(
      dataKeys?: string[] | null,
      addedFromLeft?: number | undefined,
      addedFromRight?: number | undefined,
      shift?: number | undefined,
    ): void;
  };
  DOMHandler: {
    calculateTemplateGrid(heights: number[]): void;
    gridSizesUpdated(): void;
    gridUpdated(): void;
  };
  renderHandler: { render(refresh?: number[] | string, event?: unknown): void };
  R: { DATA: number; Y_DOMAIN: number; Y_LABEL: number };
}

/**
 * Detaches a series' y scale after it has been bound once.
 *
 * The chart renders through its own scale mapper, so leaving the component's
 * `yScale` pointing at the chart's axis scale would make every subsequent
 * render re-scale through the axis a second time. Overwriting the property
 * with a constant is the upstream detach idiom (see vendor/d3fc/series/src/
 * xyBase.js, where the accessor is read back through `base.yScale()`).
 */
function detachYScale(component: Series): void {
  (component as FcSeriesRebindTarget).yScale = () => 0;
}

/**
 * Finds the accessor for the named OHLC column ("open"/"high"/"low"/"close")
 * among a metadata block's data keys. Returns undefined when the key is absent,
 * which is how d3fc's rebind handles an unset accessor.
 */
function findDataKey(
  dataKeys: DataKeyConfig[],
  key: string,
): ((d: DataPoint) => number) | undefined {
  for (const dataKey of dataKeys) {
    if (dataKey.key === key) {
      return (d: DataPoint) => columnAsNumber(d[dataKey.dataKey]);
    }
  }
  return undefined;
}

/**
 * Builds the svg fill/stroke decorator for a metadata block. A candlestick
 * metadata block carries both a bullish and a bearish colour, so the returned
 * decorator picks between them per row; anything else uses the single colour.
 */
function decorateSvgFillDecorator(metadata: SeriesMetadata) {
  const colors = metadata.color;
  let color: ColorAccessor;
  if (colors?.bullish && colors?.bearish) {
    const bullish = colors.bullish;
    const bearish = colors.bearish;
    const openKey = colors.open ?? "";
    const closeKey = colors.close ?? "";
    color = (d: DataPoint) =>
      columnAsNumber(d[openKey]) < columnAsNumber(d[closeKey])
        ? bullish
        : bearish;
  } else {
    color = () => colors?.color ?? "";
  }
  return (sel: FcSelection) => {
    sel
      .attr("stroke", (d: unknown) => color(d as DataPoint))
      .attr("fill", (d: unknown) => color(d as DataPoint));
  };
}

/** The svg stroke-only decorator for a line metadata block. */
function decorateSvgStrokeDecorator(metadata: SeriesMetadata) {
  const color = metadata.color?.color ?? "";
  return (sel: FcSelection) => {
    sel.attr("stroke", color);
  };
}

/**
 * Builds the webgl fill colour decorator. Webgl colours are RGBA triples, so
 * unlike the svg path they go through Utils.webglColor.
 */
function decorateWebglFillDecorator(
  metadata: SeriesMetadata,
  getData: () => DataPoint[] | null,
) {
  const colors = metadata.color;
  let color: (d: DataPoint) => number[];
  if (colors?.bullish && colors?.bearish) {
    const bullishColor = Utils.webglColor(colors.bullish);
    const bearishColor = Utils.webglColor(colors.bearish);
    const openKey = colors.open ?? "";
    const closeKey = colors.close ?? "";
    color = (d: DataPoint) =>
      columnAsNumber(d[openKey]) < columnAsNumber(d[closeKey])
        ? bullishColor
        : bearishColor;
  } else {
    const c = Utils.webglColor(colors?.color);
    color = () => c;
  }
  return (program: unknown) => {
    fc
      .webglFillColor()
      .data(getData() ?? [])
      .value(color)(program);
  };
}

/** The webgl stroke colour decorator for a line metadata block. */
function decorateWebglStrokeDecorator(
  metadata: SeriesMetadata,
  getData: () => DataPoint[] | null,
) {
  const color = Utils.webglColor(metadata.color?.color);
  return (program: unknown) => {
    fc
      .webglStrokeColor()
      .data(getData() ?? [])
      .value(() => color)(program);
  };
}

/**
 * Builds the d3fc series components for a pane from its metadata.
 *
 * Each metadata block names the series type (candlestick, bar, line) and the
 * data keys feeding it; this maps those onto the vendored d3fc components and
 * wires each one to the right y-axis scale.
 */
export class DataHandler {
  private chart: ChartLike;

  constructor(chart: ChartLike) {
    this.chart = chart;
  }

  configureSeries(i: number): void {
    const getDataKey = (dataKey: DataKeyConfig) =>
      (d: DataPoint) => columnAsNumber(d[dataKey.dataKey]);
    const pane = this.chart.panes[i]!;
    const series: Series[] = [];

    for (let j = pane.metadata.length - 1; j >= 0; j--) {
      const metadata = pane.metadata[j]!;

      switch (metadata.type) {
        case "candlestick": {
          const component: FcCandlestickSeries | undefined =
            this.chart.type === "webgl"
              ? fc.seriesWebglCandlestick()
              : this.chart.type === "svg"
                ? fc.seriesSvgCandlestick()
                : undefined;
          if (!component) {
            break;
          }
          metadata.series = component;
          component
            .crossValue((d: DataPoint | undefined) => (d ? d.date : Number.NaN))
            .openValue(findDataKey(metadata.dataKeys, "open"))
            .highValue(findDataKey(metadata.dataKeys, "high"))
            .lowValue(findDataKey(metadata.dataKeys, "low"))
            .closeValue(findDataKey(metadata.dataKeys, "close"));

          this.decorateComponent(component, metadata);

          const dataKey = metadata.dataKeys[0];
          if (dataKey) {
            component.yScale(this.chart.yAxes[i]![dataKey.yAxis].scale);
            detachYScale(component);
            series.push(component);
          }
          break;
        }

        case "bar": {
          const component: FcBarSeries | undefined =
            this.chart.type === "webgl"
              ? fc.seriesWebglBar()
              : this.chart.type === "svg"
                ? fc.seriesSvgBar()
                : undefined;
          if (!component) {
            break;
          }
          const dataKey = metadata.dataKeys[0];
          if (!dataKey) {
            break;
          }
          metadata.series = component;
          component
            .crossValue((d: DataPoint | undefined) => (d ? d.date : Number.NaN))
            .mainValue((d: DataPoint) => getDataKey(dataKey)(d));

          this.decorateComponent(component, metadata);
          component.yScale(this.chart.yAxes[i]![dataKey.yAxis].scale);
          detachYScale(component);
          series.push(component);
          break;
        }

        case "line": {
          const component: FcLineSeries | undefined =
            this.chart.type === "webgl"
              ? fc.seriesWebglLine()
              : this.chart.type === "svg"
                ? fc.seriesSvgLine()
                : undefined;
          if (!component) {
            break;
          }
          const dataKey = metadata.dataKeys[0];
          if (!dataKey) {
            break;
          }
          const width = metadata.width ?? 1;
          if (this.chart.type === "webgl") {
            component.lineWidth(width);
          } else {
            component.decorate((selection: FcSelection) => {
              selection.attr("stroke-width", width);
            });
          }
          component
            .crossValue((d: DataPoint | undefined) => (d ? d.date : Number.NaN))
            .mainValue((d: DataPoint) => getDataKey(dataKey)(d));

          this.decorateComponent(component, metadata);
          component.yScale(this.chart.yAxes[i]![dataKey.yAxis].scale);
          detachYScale(component);
          series.push(component);
          break;
        }
      }
    }
    this.chart.series = series;
  }

  /**
   * Attaches the metadata's colour mapping to a configured component. The
   * webgl and svg paths bind through different d3fc styles, so which
   * decorator runs depends on the chart's render mode.
   */
  private decorateComponent(
    component: FcCandlestickSeries | FcBarSeries | FcLineSeries,
    metadata: SeriesMetadata,
  ): void {
    const getData = () => this.chart.dataProvider.data;
    component.decorate(
      this.chart.type === "webgl"
        ? decorateWebglFillDecorator(metadata, getData)
        : decorateSvgFillDecorator(metadata),
    );
    if (metadata.type === "line") {
      component.decorate(
        this.chart.type === "webgl"
          ? decorateWebglStrokeDecorator(metadata, getData)
          : decorateSvgStrokeDecorator(metadata),
      );
    }
  }

  /**
   * Reacts to new data arriving: shifts the x domain when rows were added on
   * the left, rebuilds or incrementally updates the aggregate caches, then
   * re-renders.
   */
  onData(
    dataKeys: string[] | undefined,
    addedFromLeft: number | undefined,
    addedFromRight: number | undefined,
    shift: number | undefined,
    newKeys = false,
  ): void {
    const currentDomain = this.chart.xScale.domain();
    if (addedFromRight === 1) {
      const idx = Math.ceil(currentDomain[1]!);
      if ((this.chart.dataProvider.data?.length ?? 0) - 1 <= idx) {
        shift = 1;
      }
    }
    if (shift) {
      this.chart.xScale.domain([
        currentDomain[0]! + shift,
        currentDomain[1]! + shift,
      ]);
      if (addedFromLeft) {
        this.chart.drawingHandler.shift(shift);
      }
    }

    if (
      ((this.chart.dataProvider.dataCount ?? 0) > 1 &&
        ((addedFromRight ?? 0) > 0 || (addedFromLeft ?? 0) > 0)) ||
      (addedFromLeft ?? 0) > 0
    ) {
      this.chart.cacheHandler.buildCaches(
        dataKeys ?? null,
        addedFromLeft,
        addedFromRight,
        shift,
      );
    } else if (addedFromLeft === undefined && addedFromRight === undefined) {
      this.chart.cacheHandler.buildCaches(
        dataKeys ?? null,
        addedFromLeft,
        addedFromRight,
        shift,
      );
    } else {
      this.chart.cacheHandler.buildCachesPartial(
        dataKeys ?? null,
        addedFromLeft,
        addedFromRight,
        shift,
      );
    }

    if (newKeys) {
      this.chart.DOMHandler.calculateTemplateGrid(this.chart.paneHeights);
      this.chart.DOMHandler.gridSizesUpdated();
      this.chart.DOMHandler.gridUpdated();
      this.chart.renderHandler.render();
    } else {
      this.chart.renderHandler.render([
        this.chart.R.DATA,
        this.chart.R.Y_DOMAIN,
        this.chart.R.Y_LABEL,
      ]);
    }
  }
}
