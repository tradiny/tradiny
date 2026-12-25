/**
 * Type entry point for the vendored d3fc barrel (vendor/d3fc/index.js).
 *
 * The vendored source is plain JavaScript copied from upstream d3fc and is
 * never type-checked (tsconfig sets allowJs: false). This declaration file
 * mirrors the barrel's named exports with the structural types from
 * ./types.d.ts; TypeScript prefers it over index.js when resolving
 * "../vendor/d3fc" or "vendor/d3fc".
 */

import type {
  FcAxis,
  FcBarSeries,
  FcCandlestickSeries,
  FcComponent,
  FcCrosshair,
  FcGridline,
  FcLineSeries,
  FcMultiSeries,
  FcPointer,
  FcWebglStyle,
  FcZoom,
} from "./types";

export declare const annotationSvgBand: FcComponent;
export declare const annotationSvgCrosshair: () => FcCrosshair;
export declare const annotationSvgLine: FcComponent;
export declare const annotationSvgGridline: () => FcGridline;

export declare const axisTop: (scale: unknown) => FcAxis;
export declare const axisBottom: (scale: unknown) => FcAxis;
export declare const axisLeft: (scale: unknown) => FcAxis;
export declare const axisRight: (scale: unknown) => FcAxis;
export declare const axisOrdinalTop: (scale: unknown) => FcAxis;
export declare const axisOrdinalBottom: (scale: unknown) => FcAxis;
export declare const axisOrdinalLeft: (scale: unknown) => FcAxis;
export declare const axisOrdinalRight: (scale: unknown) => FcAxis;
export declare const axisLabelRotate: FcComponent;
export declare const axisLabelOffset: FcComponent;

export declare const chartSvgCartesian: () => FcComponent;
export declare const chartCanvasCartesian: () => FcComponent;
export declare const chartCartesian: (options?: Record<string, unknown>) => FcComponent & {
  webglPlotArea(plot: unknown): unknown;
  svgPlotArea(plot: unknown): unknown;
};

export declare const dataJoin: () => FcComponent;

export declare const pointer: () => FcPointer;

export declare const rebind: (target: object, source: object, ...names: string[]) => void;
export declare const rebindAll: (target: object, source: object) => void;

export declare const seriesSvgLine: () => FcLineSeries;
export declare const seriesSvgPoint: () => FcComponent;
export declare const seriesSvgBar: () => FcBarSeries;
export declare const seriesSvgErrorBar: () => FcComponent;
export declare const seriesSvgArea: () => FcComponent;
export declare const seriesSvgCandlestick: () => FcCandlestickSeries;
export declare const seriesSvgBoxPlot: () => FcComponent;
export declare const seriesSvgOhlc: () => FcComponent;
export declare const seriesSvgMulti: () => FcMultiSeries;
export declare const seriesSvgGrouped: () => FcComponent;
export declare const seriesSvgRepeat: () => FcComponent;
export declare const seriesSvgHeatmap: () => FcComponent;
export declare const seriesWebglLine: () => FcLineSeries;
export declare const seriesWebglPoint: () => FcComponent;
export declare const seriesWebglBar: () => FcBarSeries;
export declare const seriesWebglErrorBar: () => FcComponent;
export declare const seriesWebglArea: () => FcComponent;
export declare const seriesWebglCandlestick: () => FcCandlestickSeries;
export declare const seriesWebglBoxPlot: () => FcComponent;
export declare const seriesWebglOhlc: () => FcComponent;
export declare const seriesWebglMulti: () => FcMultiSeries;
export declare const seriesWebglRepeat: () => FcComponent;

export declare const shapeOhlc: FcComponent;
export declare const shapeBar: FcComponent;
export declare const shapeCandlestick: FcComponent;
export declare const shapeBoxPlot: FcComponent;
export declare const shapeErrorBar: FcComponent;

export declare const webglSeriesArea: FcComponent;
export declare const webglSeriesPoint: FcComponent;
export declare const webglSeriesLine: FcComponent;
export declare const webglSeriesOhlc: FcComponent;
export declare const webglSeriesBar: FcComponent;
export declare const webglSeriesErrorBar: FcComponent;
export declare const webglSeriesCandlestick: FcComponent;
export declare const webglSeriesBoxPlot: FcComponent;
export declare const webglFillColor: () => FcWebglStyle;
export declare const webglStrokeColor: () => FcWebglStyle;

export declare const zoom: () => FcZoom;
