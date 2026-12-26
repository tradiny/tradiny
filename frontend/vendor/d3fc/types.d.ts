/**
 * Structural type declarations for the vendored d3fc components.
 *
 * The vendored source under vendor/d3fc/ is plain JavaScript copied from
 * upstream d3fc. tsconfig.json maps the module specifier "../vendor/d3fc"
 * (and "vendor/d3fc") to *this* file, so TypeScript uses these signatures
 * instead of inferring types from the JavaScript sources. The vendor tree
 * stays byte-for-byte upstream.
 *
 * Every interface below was verified against the actual vendored source.
 */

import type { Selection } from "d3";
import type { ChartScale } from "../../types/chart";

/** Anything d3fc builds is a d3 selection of SVG or canvas elements. */
export type FcSelection = Selection<any, any, any, any, any>;

/**
 * An accessor d3fc components accept: a constant, a functor, or nothing at
 * all. The component wraps whatever it is given in `functor()`
 * (vendor/d3fc/series/src/functor.js), which substitutes a constant for a
 * non-function value, so undefined is a supported way of unsetting one.
 *
 * The functor's parameters are `any` because the vendored components invoke
 * them as `accessor(d, i)` over whatever datum their data join produced,
 * which is not a shape any declaration here can name. Call sites narrow by
 * declaring the parameter type they expect.
 */
export type FcAccessor<T> =
  | T
  | ((d: any, i?: number, data?: any[]) => T)
  | undefined;

/** A d3fc component factory that can be called as a d3 selection behaviour. */
export interface FcComponent {
  (selection: FcSelection): void;
}

// ---------------------------------------------------------------------------
// Axes (vendor/d3fc/axis/src/axis.js -> axisBase)
// ---------------------------------------------------------------------------

/** The base axis API shared by the linear and ordinal axes. */
export interface FcAxisBase {
  tickFormat(): FcAccessor<string>;
  tickFormat(format: FcAccessor<string>): FcAxisBase;
  tickSize(): number;
  tickSize(size: number): FcAxisBase;
  tickSizeInner(): number;
  tickSizeInner(size: number): FcAxisBase;
  tickSizeOuter(): number;
  tickSizeOuter(size: number): FcAxisBase;
  tickPadding(): number;
  tickPadding(padding: number): FcAxisBase;
  scale(): ChartScale;
  scale(scale: ChartScale): FcAxisBase;
  ticks(): any[];
  ticks(count: number): FcAxisBase;
  tickArguments(): any[];
  tickArguments(args: any[]): FcAxisBase;
  tickValues(): any[];
  tickValues(values: any[]): FcAxisBase;
  orient(): string;
  decorate(): (selection: FcSelection) => void;
  decorate(decorator: (selection: FcSelection) => void): FcAxisBase;
  tickCenterLabel(): boolean;
  tickCenterLabel(center: boolean): FcAxisBase;
}

/** A d3fc axis: the axisBase API plus the call behaviour. */
export interface FcAxis extends FcComponent, FcAxisBase {}

// ---------------------------------------------------------------------------
// Annotations (vendor/d3fc/annotation/src/svg/*)
// ---------------------------------------------------------------------------

/**
 * The crosshair annotation. The vendored crosshair.js rebinds the line
 * annotations' `label` accessors with y/x prefixes (include('label') +
 * rebindAll), so yLabel/xLabel exist on it at runtime; they control the text
 * rendered on the crosshair line handles (default: the datum object, which
 * would display as "[object Object]").
 */
export interface FcCrosshair extends FcComponent {
  x(): FcAccessor<number>;
  x(accessor: FcAccessor<number>): FcCrosshair;
  y(): FcAccessor<number>;
  y(accessor: FcAccessor<number>): FcCrosshair;
  xLabel(): FcAccessor<unknown>;
  xLabel(accessor: FcAccessor<unknown>): FcCrosshair;
  yLabel(): FcAccessor<unknown>;
  yLabel(accessor: FcAccessor<unknown>): FcCrosshair;
  xScale(): ChartScale;
  xScale(scale: ChartScale): FcCrosshair;
  yScale(): ChartScale;
  yScale(scale: ChartScale): FcCrosshair;
  decorate(): (selection: FcSelection, data: any, i: number) => void;
  decorate(decorator: (selection: FcSelection, data: any, i: number) => void): FcCrosshair;
}

/** The gridline annotation; xTicks/yTicks are rebinds of the ticks component. */
export interface FcGridline extends FcComponent {
  xTicks(): any;
  xTicks(ticks: any): FcGridline;
  yTicks(): any;
  yTicks(ticks: any): FcGridline;
  xKey(): (d: any, i: number) => any;
  xKey(key: (d: any, i: number) => any): FcGridline;
  yKey(): (d: any, i: number) => any;
  yKey(key: (d: any, i: number) => any): FcGridline;
  xDecorate(): (selection: FcSelection, data: any, i: number) => void;
  xDecorate(decorator: (selection: FcSelection, data: any, i: number) => void): FcGridline;
  yDecorate(): (selection: FcSelection, data: any, i: number) => void;
  yDecorate(decorator: (selection: FcSelection, data: any, i: number) => void): FcGridline;
}

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------

/**
 * The shared base of every cartesian series: a set of fluent accessors,
 * each usable as getter (no args) or setter (one arg).
 */
export interface FcSeriesBase {
  decorate(): (selection: FcSelection, data: any, i: number) => void;
  decorate(decorator: (selection: FcSelection, data: any, i: number) => void): FcSeriesBase;
  defined(): FcAccessor<boolean>;
  defined(defined: FcAccessor<boolean>): FcSeriesBase;
  xScale(): ChartScale;
  xScale(scale: ChartScale): FcSeriesBase;
  /**
   * The fluent setter form. A caller may also overwrite the accessor by
   * assigning the component's own property, which no method signature can
   * describe; see FcRebindTarget in chart/data.ts for that escape hatch.
   */
  yScale(scale: ChartScale): FcSeriesBase;
  xValues(): Array<(...args: any[]) => any>;
  yValues(): Array<(...args: any[]) => any>;
  key(): (d: any, i: number) => any;
  key(key: (d: any, i: number) => any): FcSeriesBase;
}

/** The accessors of an OHLC-style series (candlestick). */
export interface FcOhlcSeries extends FcSeriesBase {
  crossValue(): FcAccessor<number>;
  crossValue(accessor: FcAccessor<number>): FcOhlcSeries;
  openValue(): FcAccessor<number>;
  openValue(accessor: FcAccessor<number>): FcOhlcSeries;
  highValue(): FcAccessor<number>;
  highValue(accessor: FcAccessor<number>): FcOhlcSeries;
  lowValue(): FcAccessor<number>;
  lowValue(accessor: FcAccessor<number>): FcOhlcSeries;
  closeValue(): FcAccessor<number>;
  closeValue(accessor: FcAccessor<number>): FcOhlcSeries;
  bandwidth(): FcAccessor<number>;
  bandwidth(bandwidth: FcAccessor<number>): FcOhlcSeries;
  align(): string;
  align(align: string): FcOhlcSeries;
}

/** The accessors of an x/y series (bar, line, area). */
export interface FcXySeries extends FcSeriesBase {
  crossValue(): FcAccessor<number>;
  crossValue(accessor: FcAccessor<number>): FcXySeries;
  mainValue(): FcAccessor<number>;
  mainValue(accessor: FcAccessor<number>): FcXySeries;
  baseValue(): FcAccessor<number>;
  baseValue(accessor: FcAccessor<number>): FcXySeries;
  bandwidth(): FcAccessor<number>;
  bandwidth(bandwidth: FcAccessor<number>): FcXySeries;
  align(): string;
  align(align: string): FcXySeries;
  orient(): string;
  orient(orient: string): FcXySeries;
  curve(): unknown;
  curve(curve: unknown): FcXySeries;
  lineWidth(): FcAccessor<number>;
  lineWidth(width: FcAccessor<number>): FcXySeries;
}

/** A d3fc line series. */
export interface FcLineSeries extends FcComponent, FcXySeries {}

/** A d3fc bar series. */
export interface FcBarSeries extends FcComponent, FcXySeries {}

/** A d3fc candlestick series. */
export interface FcCandlestickSeries extends FcComponent, FcOhlcSeries {}

/** A d3fc multi series: composes several series behind one accessor set. */
export interface FcMultiSeries extends FcComponent {
  series(): FcComponent[];
  series(series: FcComponent[]): FcMultiSeries;
  mapping(): (data: any, index: number, series: FcComponent[]) => any;
  mapping(mapping: (data: any, index: number, series: FcComponent[]) => any): FcMultiSeries;
  xScale(): ChartScale;
  xScale(scale: ChartScale): FcMultiSeries;
  yScale(): ChartScale;
  yScale(scale: ChartScale): FcMultiSeries;
  decorate(): (selection: FcSelection, data: any, i: number) => void;
  decorate(decorator: (selection: FcSelection, data: any, i: number) => void): FcMultiSeries;
  key(): (d: any, i: number) => any;
  key(key: (d: any, i: number) => any): FcMultiSeries;
}

// ---------------------------------------------------------------------------
// Pointer / zoom (d3fc rebinds d3 behaviours)
// ---------------------------------------------------------------------------

/** A point event listener registered through the d3fc pointer. */
export interface FcPointListener {
  (this: Element, event: Array<{ x: number; y: number }>): void;
}

/** A d3fc pointer: rebinds d3-dispatch's `on` for the "point" event. */
export interface FcPointer extends FcComponent {
  on(typenames: "point"): ((this: Element, event: Array<{ x: number; y: number }>) => void) | undefined;
  on(typenames: "point", listener: null): FcPointer;
  on(typenames: "point", listener: FcPointListener): FcPointer;
  on(typenames: string, listener: null): FcPointer;
  on(typenames: string, listener: (...args: any[]) => void): FcPointer;
}

/** A d3fc zoom: rebinds the d3-zoom behaviour's configuration methods. */
export interface FcZoom extends FcComponent {
  on(): ((this: Element, event: any) => void) | undefined;
  on(typenames: string, listener: null): FcZoom;
  on(typenames: string, listener: (this: Element, event: any) => void): FcZoom;
  extent(): [[number, number], [number, number]] | (() => [[number, number], [number, number]]);
  extent(extent: [[number, number], [number, number]] | (() => [[number, number], [number, number]])): FcZoom;
  filter(): (this: Element, event: any) => boolean;
  filter(filter: (this: Element, event: any) => boolean): FcZoom;
  wheelDelta(): (this: Element, event: any) => number;
  wheelDelta(delta: (this: Element, event: any) => number): FcZoom;
  scaleExtent(): [number, number] | (() => [number, number]);
  scaleExtent(extent: [number, number] | (() => [number, number])): FcZoom;
  translateExtent(): [[number, number], [number, number]] | (() => [[number, number], [number, number]]);
  translateExtent(extent: [[number, number], [number, number]] | (() => [[number, number], [number, number]])): FcZoom;
  duration(): number | ((this: Element, event: any) => number);
  duration(duration: number | ((this: Element, event: any) => number)): FcZoom;
}

// ---------------------------------------------------------------------------
// WebGL styles (vendor/d3fc/webgl/src/style/*)
// ---------------------------------------------------------------------------

/**
 * A d3fc webgl style component (fillColor, strokeColor, ...). Created by
 * `fc.webglFillColor()` etc.; `.value()` sets the accessor and `.data()`
 * (rebound from the projected attribute buffer) binds the data array.
 */
export interface FcWebglStyle {
  (programBuilder: unknown): void;
  value(): unknown;
  value(value: unknown): FcWebglStyle;
  data(): unknown;
  data(data: unknown): FcWebglStyle;
}

/** The shape of the d3fc barrel module (vendor/d3fc/index.js). */
export interface D3fcModule {
  annotationSvgBand: FcComponent;
  annotationSvgCrosshair: () => FcCrosshair;
  annotationSvgLine: FcComponent;
  annotationSvgGridline: () => FcGridline;

  axisTop: (scale: ChartScale) => FcAxis;
  axisBottom: (scale: ChartScale) => FcAxis;
  axisLeft: (scale: ChartScale) => FcAxis;
  axisRight: (scale: ChartScale) => FcAxis;
  axisOrdinalTop: (scale: unknown) => FcAxis;
  axisOrdinalBottom: (scale: unknown) => FcAxis;
  axisOrdinalLeft: (scale: unknown) => FcAxis;
  axisOrdinalRight: (scale: unknown) => FcAxis;
  axisLabelRotate: FcComponent;
  axisLabelOffset: FcComponent;

  chartSvgCartesian: () => FcComponent;
  chartCanvasCartesian: () => FcComponent;
  chartCartesian: (options?: Record<string, unknown>) => FcChart;

  dataJoin: () => FcComponent;
  pointer: () => FcPointer;

  rebind: (target: object, source: object, ...names: string[]) => void;
  rebindAll: (target: object, source: object) => void;

  seriesSvgLine: () => FcLineSeries;
  seriesSvgPoint: () => FcComponent;
  seriesSvgBar: () => FcBarSeries;
  seriesSvgErrorBar: () => FcComponent;
  seriesSvgArea: () => FcComponent;
  seriesSvgCandlestick: () => FcCandlestickSeries;
  seriesSvgBoxPlot: () => FcComponent;
  seriesSvgOhlc: () => FcComponent;
  seriesSvgMulti: () => FcMultiSeries;
  seriesSvgGrouped: () => FcComponent;
  seriesSvgRepeat: () => FcComponent;
  seriesSvgHeatmap: () => FcComponent;
  seriesWebglLine: () => FcLineSeries;
  seriesWebglPoint: () => FcComponent;
  seriesWebglBar: () => FcBarSeries;
  seriesWebglErrorBar: () => FcComponent;
  seriesWebglArea: () => FcComponent;
  seriesWebglCandlestick: () => FcCandlestickSeries;
  seriesWebglBoxPlot: () => FcComponent;
  seriesWebglOhlc: () => FcComponent;
  seriesWebglMulti: () => FcMultiSeries;
  seriesWebglRepeat: () => FcComponent;

  shapeOhlc: FcComponent;
  shapeBar: FcComponent;
  shapeCandlestick: FcComponent;
  shapeBoxPlot: FcComponent;
  shapeErrorBar: FcComponent;

  webglSeriesArea: FcComponent;
  webglSeriesPoint: FcComponent;
  webglSeriesLine: FcComponent;
  webglSeriesOhlc: FcComponent;
  webglSeriesBar: FcComponent;
  webglSeriesErrorBar: FcComponent;
  webglSeriesCandlestick: FcComponent;
  webglSeriesBoxPlot: FcComponent;
  webglFillColor: () => FcWebglStyle;
  webglStrokeColor: () => FcWebglStyle;

  zoom: () => FcZoom;
}

/**
 * The cartesian chart component. The app reads `panes`, `yAxes`, `type`,
 * `xScale` off it and calls `webglPlotArea`/`svgPlotArea` with the composed
 * multi series.
 */
export interface FcChart extends FcComponent {
  width(): number;
  width(width: number): FcChart;
  height(): number;
  height(height: number): FcChart;
  margin(): unknown;
  margin(margin: unknown): FcChart;
  xScale(): ChartScale;
  xScale(scale: ChartScale): FcChart;
  yScale(): ChartScale;
  yScale(scale: ChartScale): FcChart;
  webglPlotArea(): unknown;
  webglPlotArea(plot: FcMultiSeries): FcChart;
  svgPlotArea(): unknown;
  svgPlotArea(plot: FcMultiSeries): FcChart;
  canvas(): unknown;
  draw(): void;
  [key: string]: any;
}
