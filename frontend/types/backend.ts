/**
 * Type definitions for the shapes the Tradiny backend sends over the
 * WebSocket protocol, plus the core data structures the chart layer builds
 * from them.
 *
 * These mirror the payloads produced by backend/app/handlers.py and the
 * per-provider format_datapoint methods. Keeping them in one place means the
 * wire format is checked in exactly one location rather than re-derived at
 * every use site.
 */

import type {
  IndicatorDataMap,
  IndicatorDefinition,
  IndicatorInputs,
  IndicatorRenderSettings,
  LegendEntry,
} from "./config";

/** A timestamp as the backend serializes it: "YYYY-MM-DD HH:MM:SS" in UTC. */
export type BackendDate = string;

/**
 * One named column of a data row. The backend names the columns
 * "<source>-<name>-<interval>-<field>", which are only known at runtime, so
 * rows carry them behind an index signature.
 *
 * The signature is `unknown` rather than `any` on purpose: an `any` there
 * would leak into every other read on the row, since TypeScript widens the
 * whole object's apparent type through it. `unknown` confines the
 * uncertainty to the one lookup that is genuinely dynamic and forces the
 * consumer to narrow at that point.
 */
export type ColumnValue = unknown;

/**
 * One candlestick row as the backend sends it: a `date` timestamp string
 * plus one column per data key.
 */
export interface CandleRow {
  date: BackendDate;
  [key: string]: ColumnValue;
}

/**
 * A row after the frontend has indexed it. `_date` is the raw wire string,
 * `_dateObj` is the parsed Date the axis formatters read through their UTC
 * accessors, and `index` is the position in the provider's data array.
 *
 * `_dateObj` is nullable on purpose: a row whose date string cannot be
 * parsed must be representable rather than crashing downstream consumers.
 */
export interface DataPoint extends Omit<CandleRow, "date"> {
  /**
   * On the wire `date` is the timestamp string; once merged into the
   * provider's data array it is replaced by the row's numeric index.
   */
  date: number;
  index: number;
  _date: BackendDate;
  _dateObj: Date | null;
  [key: string]: ColumnValue;
}

/** A single data subscription the frontend asks the backend for. */
export interface DataSubscription {
  type: "data";
  source: string;
  name: string;
  interval: string;
  count: number;
}

/**
 * The wire entry for one indicator subscription in a data-provider config:
 * the indicator definition plus its inputs and per-output data map.
 */
export interface IndicatorSubscription {
  type: "indicator";
  id?: string;
  indicator?: IndicatorDefinition;
  inputs?: IndicatorInputs;
  dataMap?: IndicatorDataMap;
  count?: number;
  /**
   * Render settings the backend attaches when it has already built the
   * indicator's pane/axis/scale/color bindings (see IndicatorRenderSettings
   * in ./config). Absent when the frontend must build them itself.
   */
  render?: IndicatorRenderSettings;
}

/** One entry of a DataProvider data-provider config's `data` array. */
export type DataProviderEntry = DataSubscription | IndicatorSubscription;

/**
 * A row of the backend's `data_entities` table (db.py:
 * unserialize_data_entity), as returned by the `search_data` /
 * `search_indicators` requests and by each `scan_result` frame.
 *
 * `details` is JSON: for type "data" it holds the data-provider dataset
 * descriptor (source/source_label/name/name_label/categories/type); for
 * type "indicator" it holds the indicator registry entry
 * (categories/columns/inputs/outputs/...). Only the fields the frontend
 * reads are declared; the index signature keeps the remaining
 * backend-supplied keys accessible as `unknown`.
 */
export interface DataEntityDetails {
  /**
   * Present on every "data" entity: the provider and dataset the search
   * matched. Optional on the wire shape because an "indicator" entity's
   * details carry the indicator registry entry instead.
   */
  source?: string;
  source_label?: string;
  name_label?: string;
  name?: string;
  type?: string;
  categories?: string[];
  columns?: string[];
  inputs?: { name: string; default?: unknown[]; space?: unknown }[];
  outputs?: { name: string; y_axis: string; multi?: boolean; render?: Record<string, unknown> }[];
  [key: string]: unknown;
}

export interface DataEntity {
  id: string;
  name: string;
  type: "data" | "indicator";
  details: DataEntityDetails;
  /** Rows the backend will send for this subscription, when the search frame carried one. */
  count?: number;
}

/** The payload of one scan_result frame from the backend. */
export interface ScanResultMessage extends MessageBase {
  type: "scan_result";
  data: DataEntity;
  data_values: Record<string, unknown>;
}

/** One entry of DataProvider.keyToData: the wire key -> subscription mapping. */
export interface KeyToDataEntry {
  source?: string;
  name?: string;
  interval?: string;
  key?: string;
}

/** The envelope every backend message shares: a discriminator plus source. */
export interface MessageBase {
  type: string;
  source?: string;
  name?: string;
  interval?: string;
}

/** Initial batch of historical data, sent once per subscription. */
export interface DataInitMessage extends MessageBase {
  type: "data_init";
  data: CandleRow[];
  metadata?: Record<string, unknown>;
}

/** A follow-up batch of historical data (requesting an earlier range). */
export interface DataHistoryMessage extends MessageBase {
  type: "data_history";
  data: CandleRow[];
  metadata?: Record<string, unknown>;
}

/** A live increment for an existing series: one row per frame. */
export interface DataUpdateMessage extends MessageBase {
  type: "data_update";
  data: CandleRow;
}

/** The backend reported that it has no data for the request. */
export interface NoDataMessage extends MessageBase {
  type: "no_data";
  id?: string;
}

/** Indicator configuration echoed back from the backend. */
export interface IndicatorInputsMessage extends MessageBase {
  type: "indicator_inputs";
  indicator: Record<string, unknown>;
  data_map: Record<string, unknown>;
  best_fitness?: number;
  inputs?: unknown;
}

/**
 * An indicator's initial batch, mirroring DataInitMessage but carrying the
 * indicator id and, when the backend stores drawing annotations for the
 * instrument, the serialized annotations.
 */
export interface IndicatorInitMessage extends MessageBase {
  type: "indicator_init";
  data: CandleRow[];
  id?: string;
  /**
   * The stored drawing annotations for the instrument. The backend accepts
   * either a single pane's worth or an (outputs, annotations) tuple, so it
   * arrives as unknown and is re-typed where it is consumed.
   */
  annotations?: unknown;
}

/** An indicator history batch (an earlier range of an existing indicator). */
export interface IndicatorHistoryMessage extends MessageBase {
  type: "indicator_history";
  data: CandleRow[];
  id?: string;
}

/** A live increment for an indicator series. */
export interface IndicatorUpdateMessage extends MessageBase {
  type: "indicator_update";
  data: CandleRow;
}

/** One row of the `data_search` reply: a matching data entity. */
export interface DataSearchMessage extends MessageBase {
  type: "data_search";
  data: DataEntity[];
}

/**
 * The frames the frontend narrows on but that carry no payload of their own
 * beyond `message`: the generic fallback member of BackendMessage. Declaring
 * it keeps the narrowing exhaustive instead of leaking `unknown` at every
 * `message.data` read.
 */
export type UnhandledMessage = never;

/**
 * One drawn line as stored: the wire form of DrawingLine.
 *
 * The difference from the live shape is the points. A live drawing stores its
 * points in the chart's numeric x-index space; the stored form uses absolute
 * date strings so a drawing survives a reload against a different data range.
 * The optional styling fields are carried through unchanged.
 */
export interface SerializedDrawingLine {
  type: string;
  i: number;
  id: number;
  points: [BackendDate, number][];
  color?: string | null;
  width?: number;
  move?: boolean;
  movePoints?: boolean;
  fill?: string;
  opacity?: number;
  fib?: { v: number; c: string };
  text?: string;
  size?: number;
}

/** One pane's stored drawings. */
export interface SerializedDrawingPaneData {
  lines: SerializedDrawingLine[];
}

/** Progress of a market scan, one frame per scanned entity. */
export interface ScanProgressMessage extends MessageBase {
  type: "scan_progress";
  message: string;
}

/** The completed list of matching data entities. */
export interface SearchDataDoneMessage extends MessageBase {
  type: "search_data_done";
  results: DataEntity[];
}

/** The completed list of matching indicator definitions. */
export interface SearchIndicatorsDoneMessage extends MessageBase {
  type: "search_indicators_done";
  results: IndicatorDefinition[];
}

/** The VAPID public key for push subscriptions. */
export interface VapidPublicKeyMessage extends MessageBase {
  type: "vapid_public_key";
  vapid_public_key: string;
}

/** One chunk of the LLM prompt/reply stream. */
export interface PromptResponseMessage extends MessageBase {
  type: "prompt_response";
  response: string;
}

/** A backend-originated notification shown to the user. */
export interface NotificationMessage extends MessageBase {
  type: "notification";
  message: string;
}

/**
 * The union of everything the backend can push. `type` is the discriminator,
 * so narrowing on it yields the specific shape.
 */
export type BackendMessage =
  | DataInitMessage
  | DataHistoryMessage
  | DataUpdateMessage
  | NoDataMessage
  | IndicatorInputsMessage
  | IndicatorInitMessage
  | IndicatorHistoryMessage
  | IndicatorUpdateMessage
  | DataSearchMessage
  | ScanProgressMessage
  | ScanResultMessage
  | SearchDataDoneMessage
  | SearchIndicatorsDoneMessage
  | VapidPublicKeyMessage
  | PromptResponseMessage
  | NotificationMessage
  | UnhandledMessage;

/** Type guard for the discriminated union. */
export function isBackendMessage(
  value: unknown,
): value is BackendMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as MessageBase).type === "string"
  );
}

/** Chart interval strings the axis formatter dispatches on. */
export type Interval =
  | "1m"
  | "5m"
  | "15m"
  | "30m"
  | "1h"
  | "2h"
  | "3h"
  | "4h"
  | "6h"
  | "8h"
  | "12h"
  | "1d"
  | "3d"
  | "1w"
  | "1M";

/** A pixel range on an axis, as [min, max]. */
export type PixelRange = [number, number];

/** A data range on an axis, as [min, max]. */
export type DataRange = [number, number];

/** Text alignment for positioned labels. */
export type TextAlign = "start" | "middle" | "end";

/** Vertical alignment for positioned labels. */
export type VerticalAlign = "top" | "middle" | "bottom";

/** Which side of a pane an axis is drawn on. */
export type AxisOrient = "left" | "right";

/** Scale family an axis uses. */
export type AxisScaleType = "linear" | "log";

/** A y-axis configuration entry from a pane definition. */
export interface YAxisConfig {
  type: AxisScaleType;
  key: string;
  orient: AxisOrient;
  dynamic?: boolean;
  height?: number;
  position?: "top" | "bottom";
  tickFormat?: string;
  color?: string;
  /**
   * The [column, row] cell of the CSS grid this axis occupies. The DOM handler
   * computes these from the grid template (see DOMHandler.gridPositionsUpdated),
   * so they are numbers rather than the strings the style API expects.
   */
  gridPosition?: [number, number];
}

/**
 * The colour binding of a plotted series. A line/bar metadata block carries a
 * single `color`; a candlestick block carries `bullish`/`bearish` plus the
 * `open`/`close` data keys the direction test reads. Both forms share one
 * shape because the backend emits whichever the series type needs.
 */
export interface SeriesColorBinding {
  color?: string;
  bullish?: string;
  bearish?: string;
  open?: string;
  close?: string;
  [key: string]: string | undefined;
}

/** A metadata block describing one plotted series. */
export interface SeriesMetadata {
  type: string;
  dataKeys: DataKeyConfig[];
  spacingFactor?: number;
  /** Stroke thickness for line series, in pixels. */
  width?: number;
  color?: SeriesColorBinding;
  legend?: LegendEntry[];
  /**
   * Set by the frontend's DataHandler.configureSeries: the d3fc component the
   * metadata block renders through. The backend does not send it; it is the
   * render layer's own annotation on the config object.
   */
  series?: unknown;
  [key: string]: unknown;
}

/** One plotted value within a series. */
export interface DataKeyConfig {
  dataKey: string;
  key?: string;
  yAxis: string;
  label?: boolean;
  labelColor?: SeriesColorBinding;
  labelBg?: SeriesColorBinding;
  [key: string]: unknown;
}

/** A pane definition from a chart configuration. */
export interface PaneConfig {
  name: string;
  height?: number;
  yAxes: YAxisConfig[];
  metadata: SeriesMetadata[];
  [key: string]: unknown;
}

/** A chart definition from a grid configuration. */
export interface ChartConfig {
  dataProvider: DataProviderConfig;
  visiblePoints?: number;
  gridPosition?: string;
  panes: PaneConfig[];
  [key: string]: unknown;
}

/** Data provider configuration for one chart. */
export interface DataProviderConfig {
  url?: string;
  data?: DataProviderEntry[];
  full_url?: string;
  [key: string]: unknown;
}

/** The top-level configuration handed to TradinyChart.initialize. */
export interface GridConfig {
  elementId: string;
  grid?: string;
  theme?: string;
  charts: ChartConfig[];
  [key: string]: unknown;
}

/**
 * The options object TradinyChart.initialize (and GridHandler) receive and
 * mutate. It is deliberately permissive: the same object is deep-copied and
 * re-fed through initialize when the grid layout, interval, or a saved chart
 * changes, so keys are added and removed at runtime (grid.ts deletes
 * `charts`, save.ts deletes `gridHandler`/`gridPosition`/`elementId`).
 *
 * The keys the chart layer actually reads are declared explicitly below; the
 * index signature absorbs the remaining configuration keys that flow through
 * untouched. Typing `options` as ChartOptions means consumers reading
 * dynamic keys get `unknown` rather than `any`.
 */
export interface ChartOptions {
  id?: string;
  type?: string;
  size?: string;
  theme?: string;
  grid?: string;
  elementId?: string;
  gridPosition?: string;
  gridHandler?: unknown;
  dataProvider?: DataProviderConfig;
  panes?: PaneConfig[];
  charts?: ChartConfig[];
  metadata?: Record<string, unknown>;
  initialZoom?: { start: BackendDate; end: BackendDate };
  paddingPixels?: number;
  dynamicYAxis?: boolean;
  visiblePoints?: number;
  gridLines?: boolean;
  pointSpacingFactor?: number;
  features?: string[];
  indicatorMetadataAlreadyAdded?: boolean;
  [key: string]: unknown;
}