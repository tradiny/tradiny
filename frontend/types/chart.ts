/**
 * Types shared across more than one chart module.
 *
 * Shapes that belong to exactly one module live in that module. Shapes that
 * cross the WebSocket boundary live in types/backend.ts. See
 * types/README.md for the full rule set.
 */

import * as d3 from "d3";

import type {
  AxisOrient,
  AxisScaleType,
  DataKeyConfig,
  Interval,
  PaneConfig,
  SeriesMetadata,
  YAxisConfig,
} from "./backend";
import type {
  FcAxis,
  FcChart,
  FcComponent,
  FcCrosshair,
  FcGridline,
  FcMultiSeries,
  FcPointer,
  FcZoom,
} from "../vendor/d3fc/types";
import type { DequeOfSegmentTrees } from "../chart/tree4";
import type { DrawingPaneData } from "../chart/drawing";
import type { CustomTickDateFormatter } from "../chart/customtickformatter";
import type { ChartOptions } from "./backend";

// The handler classes the chart holds. `import type` keeps these erased, so
// the runtime cycle that already exists between the handlers and TradinyChart
// is not widened by the type graph.
import type { DataProvider } from "../chart/dataprovider";
import type { SaveHandler } from "../chart/save";
import type { Renderer } from "../renderer";
import type { GridHandler } from "../chart/grid";
import type { AxisHandler } from "../chart/axis";
import type { RenderHandler } from "../chart/render";
import type { InteractionHandler } from "../chart/interaction";
import type { OperationsHandler } from "../chart/operations";
import type { DrawingHandler } from "../chart/drawing";
import type { DOMHandler } from "../chart/dom";
import type { CacheHandler } from "../chart/cache";
import type { DataHandler } from "../chart/data";

/** A pixel range on an axis, as [min, max]. */
export type PixelRange = [number, number];

/** A data range on an axis, as [min, max]. */
export type DataRange = [number, number];

/** Text alignment for a positioned label. */
export type TextAlign = "start" | "middle" | "end";

/** Vertical alignment for a positioned label. */
export type VerticalAlign = "top" | "middle" | "bottom";

/** Where a label sits relative to its anchor. */
export interface LabelPosition {
  x: number;
  y: number;
  i?: number;
}

/** A measured text width used when laying out axes. */
export interface TextMetrics {
  width: number;
}

/** The shape of a d3 scale the chart reads from and writes to. */
export interface ChartScale {
  (value: number): number;
  domain(): number[];
  domain(domain: number[]): ChartScale;
  range(): number[];
  range(range: number[]): ChartScale;
  invert(value: number): number;
  ticks?(count?: number): number[];
  copy?(): ChartScale;
  clamp?(clamp: boolean): ChartScale;
  base?(base: number): ChartScale;
}

/** An axis the chart draws: a d3 axis plus its scale and metadata. */
export interface ChartAxis {
  scale: ChartScale;
  axis: {
    scale(scale: ChartScale): unknown;
    ticks(count: number): unknown;
    tickFormat(format: TickFormatter | string): unknown;
  };
  meta: YAxisConfig;
  prevDomain?: DataRange;
  /**
   * The crosshair value label the axis handler draws for this axis. The axis
   * handler creates it lazily on first hover and tears it down again, which is
   * why the selections are optional members rather than required ones.
   */
  label?: AxisLabel;
  /**
   * Per-data-key "last value" labels. Keyed by data key; created lazily the
   * same way `label` is.
   */
  labelLast?: Record<string, AxisLabel>;
}

/**
 * One hover/last-value label the axis handler draws on an axis: a `<g>`
 * holding a background `<rect>` and a `<text>`, plus whatever measurement the
 * caller cached alongside them.
 *
 * The members are optional because the handler builds them incrementally
 * (`g` first, then `bg`/`text`) and deletes the whole record when the label
 * goes away.
 */
export interface AxisLabel {
  g?: d3.Selection<SVGGElement, unknown, null, undefined>;
  bg?: d3.Selection<SVGRectElement, unknown, null, undefined>;
  text?: d3.Selection<SVGTextElement, unknown, null, undefined>;
  /** Measured label width, in pixels; only the x-axis label caches one. */
  w?: number;
  [key: string]: unknown;
}

/** A pointer/crosshair handle for one pane. */
export interface ChartPointer {
  (selection?: unknown): void;
}

/** The pane record the chart builds from a PaneConfig. */
export interface PaneRecord {
  name: string;
  metadata: SeriesMetadata[];
  yAxes: YAxisConfig[];
  height?: number;
  /** Extra keys the backend's pane definition carries through untouched. */
  [key: string]: unknown;
}

/** The d3 tick formatter d3 itself calls: (domainValue, index, ticks). */
export type D3TickFormat = (
  domainValue: number,
  index: number,
  ticks: number[],
) => string;

/**
 * A d3 tick formatter: given the tick's domain value, its index and the full
 * tick array, return the label to render.
 *
 * The third parameter is `unknown[]` rather than a d3 TypedArray because d3
 * passes a TypedArray when the scale is numeric but the chart also calls the
 * formatter directly with plain arrays (see AxisHandler.addXLabel), and the
 * formatters never index into it positionally beyond `.length`.
 */
export type TickFormatter = (
  domainValue: unknown,
  index: number,
  ticks: unknown[],
) => string;


/**
 * The chart object that all handlers receive. This is the central mutable
 * state container; handlers read and write its properties directly.
 *
 * It deliberately has no index signature: an `[key: string]: any` there made
 * every property access on the chart resolve to `any`, which silenced the
 * checker for the whole frontend. The members below are the complete set the
 * handlers touch; a missing member is a real error, not a suppression.
 */
export interface ChartContext {
  /** DOM id of the chart root element; every chart is mounted under it. */
  elementId: string;
  /** Chart identifier derived from the data source. */
  id?: string;
  /** The options object this chart was initialized with. */
  options: ChartOptions;
  /** "svg" or "webgl", selecting which d3fc components are built. */
  type: "svg" | "webgl";
  /** One record per pane: the plotted series and the pane's y axes. */
  panes: PaneRecord[];
  /** Per-pane y-axis records, keyed by axis key. */
  yAxes: Array<Record<string, ChartAxis>>;
  /** Per-pane svg selections the y axes draw into. */
  yAxesSvg: Array<Record<string, d3.Selection<SVGElement, unknown, null, undefined>>>;
  /** Per-orientation measured y-axis column widths. */
  yAxesWidths: number[][];
  /** Per-axis division factor converting displayed values to raw values. */
  yAxesDivision: Record<string, number>;
  /** Per-axis display precision (decimal places). */
  yAxesPrecision: Record<string, number>;
  /** The first (primary) axis key of each pane. */
  firstAxisKey: string[];
  /** Measured width of the plotting area, in pixels. */
  paneWidth: number;
  /** Height of each pane, in pixels. */
  paneHeights: number[];
  /** Bottom padding reserved for the x axis, in pixels. */
  yAxisPadding?: number;
  /** Font size in pixels; every svg is sized against it. */
  fontSize: number;
  /** Measured height of a line of text at `fontSize`. */
  textHeight?: number;
  /** Number of points to show before autoscaling. */
  visiblePoints?: number;
  /** Extra points beyond the requested window. */
  paddingPixels?: number;
  /** Extra horizontal spacing between points, as a factor. */
  pointSpacingFactor?: number;
  /** Whether the y axis rescales as data arrives. */
  dynamicYAxis?: boolean;
  /** Enable the pane grid lines. */
  enableGridLines?: boolean;
  /** Feature flags the DOM handler reads to show/hide controls. */
  features: string[];
  /** Default bullish candle colour from the theme. */
  defaultBullishCandleColor?: string;
  /** Default bearish candle colour from the theme. */
  defaultBearishCandleColor?: string;
  /** Chart size name ("small" | "medium" | "large" | ...). */
  size?: string;
  /** Width of the controls column, in pixels. */
  widthControls: number;
  /** Height of the x axis strip, in pixels. */
  xAxisHeight: number;
  /** Grid column/row the x axis occupies. */
  xAxisGridPosition: [number, number];
  /** True while the window is being resized. */
  resizing?: boolean;
  /** Whether the legend is expanded by default. */
  legendExpandedDefault?: boolean;
  /** Position of this chart within a grid, e.g. "1x2". */
  gridPosition?: string;
  /** Metadata carried by the chart's data source. */
  metadata?: Record<string, unknown>;
  /** Zoom range the chart was opened at, by date string. */
  initialZoom?: { start: string; end: string };
  /** The x scale shared by every pane. */
  xScale: ChartScale;
  /** The x axis, once configured by the axis handler. */
  xAxis?: FcAxis;
  /** The svg the x axis draws into. */
  xAxisSvg?: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  /** The grid cell the x axis occupies. */
  xAxisEl?: d3.Selection<HTMLElement, unknown, null, undefined>;
  /** The hover label the axis handler draws on the x axis. */
  xAxisLabel?: AxisLabel;
  /**
   * The d3 selection of the chart's root element. Required because every
   * handler reads it through the chart; DOMHandler.initialize assigns it
   * before any other handler runs.
   */
  d3ContainerEl: d3.Selection<HTMLElement, unknown, null, undefined>;
  /** The chart's root DOM element. */
  domContainerEl: HTMLElement;
  /** Selection of the controls strip outside the panes. */
  controlsOuterEl: d3.Selection<HTMLElement, unknown, null, undefined>;
  /** Selection of the controls area within the panes. */
  controlsEl: d3.Selection<HTMLElement, unknown, null, undefined>;
  /** Selection of the settings popup area. */
  settingsEl: d3.Selection<HTMLElement, unknown, null, undefined>;
  /** Per-pane chart selection. */
  d3ChartEls: Array<d3.Selection<HTMLElement, unknown, null, undefined>>;
  /** Per-pane chart svg, where the y axes draw. */
  d3ChartSvgEls: Array<d3.Selection<SVGElement, unknown, null, undefined>>;
  /** Per-pane chart DOM elements. */
  domChartEls: Array<unknown>;
  /** Per-pane d3fc cartesian chart. */
  fcCharts?: FcChart[];
  /** Per-pane d3fc zoom behaviour. */
  zoom?: FcZoom;
  /** Per-pane d3fc multi-series annotation. */
  svgMultiSeries?: FcMultiSeries[];
  /** Per-pane webgl multi-series annotation. */
  webglMultiSeries?: FcMultiSeries[];
  /** Per-pane d3fc gridlines. */
  gridlines?: FcGridline[];
  /** Per-pane d3fc crosshairs. */
  crosshairs?: FcCrosshair[];
  /** Per-pane d3fc pointers. */
  pointers?: FcPointer[];
  /** The d3fc series components the data handler configured. */
  series?: FcComponent[];
  /** Per-pane x-axis delimiter element. */
  delimiterEls: Array<d3.Selection<HTMLElement, unknown, null, undefined>>;
  /**
   * Per-pane min/max aggregate caches, one Map per pane keyed by data key.
   * Required: writers index it positionally (see operations.ts refresh).
   */
  dataCache: Array<Map<string, DequeOfSegmentTrees>>;
  /** Data keys currently loading, per request. */
  loadingKeys?: Array<Array<string>>;
  /** Drawing annotations, one entry per pane. */
  drawingData?: DrawingPaneData[];
  /** Per-pane canvas/surface the drawings render into. */
  drawingCanvases?: Array<d3.Selection<SVGElement, unknown, null, undefined>>;
  /** Active d3 drag behaviours on drawn elements. */
  drawingDrags?: unknown[];
  /** Undo history of drawing operations. */
  history?: Array<{ remove: () => void }>;
  /** The x-axis tick formatter, built by the axis handler. */
  customTickDateFormater?: CustomTickDateFormatter;
  /** The data provider feeding this chart. */
  dataProvider: DataProvider;
  /**
   * Render-reason constants (see RenderHandler.R). RenderHandler.R is the
   * source of truth and the chart copies the reference onto itself; the member
   * is required because every handler reads it.
   */
  R: {
    DATA: number;
    MOVE: number;
    ZOOM: number;
    CROSSHAIR: number;
    X_DOMAIN: number;
    Y_DOMAIN: number;
    X_LABEL: number;
    Y_LABEL: number;
    any: (array1: number[], array2: number[]) => boolean;
  };
  /** The current crosshair position, as { pane, pixel }. */
  mousePosition?: { i: number; position: { x: number; y: number } };
  /** The pixel the last pan drag started from. */
  initialPosition?: { x: number; y: number };
  /** Current x-axis domain. */
  _domain?: DataRange;

  // Handlers, filled in during initialize(). Required because TradinyChart
  // constructs every one of them before the first handler body runs, so by the
  // time any handler dereferences a sibling it is set. Handlers that may
  // legitimately be absent (drawing, renderer, grid) stay optional.
  saveHandler: SaveHandler;
  renderer?: Renderer;
  gridHandler?: GridHandler;
  /**
   * Pops the last pane off the history stack. TradinyChart owns it; the
   * drawing tool palette is written against a narrower structural type, so it
   * is declared here too rather than widening DrawPicker's parameter.
   */
  back(): void;
  axisHandler: AxisHandler;
  interactionHandler: InteractionHandler;
  operationsHandler?: OperationsHandler;
  drawingHandler: DrawingHandler;
  DOMHandler: DOMHandler;
  cacheHandler: CacheHandler;
  dataHandler: DataHandler;
  /**
   * Required because every handler dereferences it. TradinyChart.initialize
   * constructs it before the other handlers, so by the time any handler body
   * runs it is set.
   */
  renderHandler: RenderHandler;
}

/** Re-exported so consumers can import chart-level types from one place. */
export type {
  AxisOrient,
  AxisScaleType,
  DataKeyConfig,
  Interval,
  PaneConfig,
  SeriesMetadata,
  YAxisConfig,
};