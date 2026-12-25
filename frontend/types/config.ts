/**
 * Domain types for the chart configuration objects the frontend accepts,
 * builds, serializes, and echoes back to the backend.
 *
 * These shapes are defined by the chart-config files (see examples/*.html)
 * and by the indicator registry the backend exposes; they are *not* the raw
 * WebSocket wire format (that lives in types/backend.ts).
 */

/** One indicator output channel declaration. */
export interface IndicatorOutput {
  name: string;
  y_axis: string;
  multi?: boolean;
  render?: IndicatorOutputRender;
}

/** Per-output render hints supplied by an indicator registry. */
export interface IndicatorOutputRender {
  color?: string;
  width?: number;
  legend?: LegendEntry[];
}

/** One declared input of an indicator, with its default value(s). */
export interface IndicatorInputDecl {
  name: string;
  default?: unknown[];
}

/** One parameter-optimization strategy an indicator can expose. */
export interface OptimizationStrategy {
  strategy: string;
  title?: string;
  settings?: Record<string, unknown>;
}

/** The `details` block of an indicator definition. */
export interface IndicatorDetails {
  categories?: string[];
  library?: string;
  columns?: string[];
  inputs?: IndicatorInputDecl[];
  outputs?: IndicatorOutput[];
  optimization_strategies?: OptimizationStrategy[];
}

/** An indicator definition as referenced from a chart config. */
export interface IndicatorDefinition {
  id: string;
  name?: string;
  type?: string;
  details?: IndicatorDetails;
}

/**
 * The per-output-field binding of one data subscription, as produced by the
 * indicator add-panel: maps a short field name ("close", "open", ...) to the
 * fully-qualified data key of the subscribed series.
 */
export interface IndicatorDataMapEntry {
  source: string;
  name: string;
  interval: string;
  value: string;
  dataKey?: string;
}

/** Indicator input bindings keyed by the data-map entry they read from. */
export type IndicatorDataMap = Record<string, IndicatorDataMapEntry>;

/**
 * A y-axis assignment map: output/axis key -> axis name. The special values
 * "New right axis" / "New left axis" ask the chart to create a fresh axis,
 * and "Disable" hides the channel entirely.
 */
export type AxisAssignmentMap = Record<string, string>;

/** A y-scale type map: axis key -> scale kind (as used by d3 scales). */
export type ScaleAssignmentMap = Record<string, "linear" | "log">;

/**
 * The color map used when adding data/indicators: short key ("color",
 * an output data key, or a substring matched for multi outputs) -> CSS color.
 */
export type ColorAssignmentMap = Record<string, string>;

/** Values for the input fields of an indicator, as entered by the user. */
export type IndicatorInputs = Record<string, string | number>;

/**
 * A data request the frontend sends over the WebSocket to subscribe to one
 * series (the `data_init`/`data_history` request side).
 */
export interface DataRequest {
  type: "data";
  source: string;
  name: string;
  interval: string;
  count?: number;
}

/** An indicator request the frontend sends over the WebSocket. */
export interface IndicatorRequest {
  type: "indicator";
  id: string;
  indicator: IndicatorDefinition;
  inputs: IndicatorInputs;
  dataMap: IndicatorDataMap;
  range?: [string, string];
}

/** A legend entry attached to a pane's series metadata. */
export interface LegendEntry {
  icon: string;
  label: unknown;
  color?: string;
}

/**
 * The render settings operations.ts builds when an indicator is added:
 * which pane it lands on, which axis/scale/color each output binds to.
 * Consumed by operations.onIndicatorData and
 * dataprovider.setKeysToAxisBasedOnIndicatorSettings.
 */
export interface IndicatorRenderSettings {
  indicatorId: string;
  indicator: IndicatorDefinition;
  inputs: IndicatorInputs;
  paneIdx: number;
  axesMap: AxisAssignmentMap;
  scalesMap: ScaleAssignmentMap;
  colorMap: ColorAssignmentMap;
}

/** One y-axis group produced by grouping indicator outputs by y_axis. */
export interface YAxesGroup {
  y_axis: string;
  keys: string[];
}
