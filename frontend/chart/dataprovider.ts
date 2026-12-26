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

import { Utils } from "./utils";

import { WebSocketManager } from "../ws";

import type { ChartContext } from "../types/chart";
import type { SerializedDrawingPaneData } from "../types/backend";
import type {
  BackendMessage,
  CandleRow,
  DataPoint,
  DataProviderConfig,
  DataProviderEntry,
  DataSubscription,
  DataEntity,
  IndicatorInputsMessage,
  IndicatorSubscription,
  KeyToDataEntry,
  ScanResultMessage,
} from "../types/backend";
import type { IndicatorDefinition, IndicatorRenderSettings, IndicatorRequest } from "../types/config";

/** Rows a data subscription asks the backend for when none is specified. */
const DEFAULT_DATA_COUNT = 300;

/**
 * The callback a data/indicator subscription fires once its initial batch has
 * arrived. Data subscriptions are called with no argument; indicator
 * subscriptions are called with the keys the backend added, so the chart can
 * bind them to a pane's metadata.
 */
type DataSubscriptionCallback = (newKeys?: string[]) => void;

/**
 * The result of prepareData: the indexed rows plus what changed about them,
 * which the message handler forwards to the chart's update listeners.
 */
interface PreparedData {
  data: DataPoint[] | null;
  newIndexesAdded: number;
  shift: number;
  keysUpdated: string[];
  newKeys: string[];
}

/**
 * One pending history request the frontend sent: the request shape plus the
 * `loaded` flag the message handler flips when the matching frame arrives.
 */
interface HistoryRequest {
  type: string;
  source?: string;
  name?: string;
  interval?: string;
  id?: string;
  end?: string;
  count?: number;
  range?: [string, string];
  loaded: boolean;
}

export class DataProvider {
  private chart: ChartContext;
  config: DataProviderConfig;
  private _onReady: Array<() => void> = [];
  private _connected = false;
  private _onConnect: Array<() => void> = [];
  private _onUpdated: Array<(keys: string[] | undefined, left: number | undefined, right: number | undefined, shift: number | undefined, addedKeys?: boolean) => void> = [];
  private _onData: Record<string, DataSubscriptionCallback> = {};
  _onIndicatorData: Record<string, DataSubscriptionCallback> = {};
  keyToData: Record<string, KeyToDataEntry> = {};
  keyToMetadata: Record<string, Record<string, unknown>> = {};
  private keyToAxis: Record<string, string> = {};
  dividers: Record<string, number> = {};
  private dividersPerAxis: Record<string, number> = {};
  data: DataPoint[] | null = null;
  interval: string = "1h";
  subscription: PushSubscription | null = null;
  private disable = false;
  private loadingHistory = false;
  private _indicatorsOnDataInitAdded = false;
  private indicatorsToAddOnDataInit: IndicatorSubscription[] = [];
  dateToIndexMap: Map<string, number> = new Map();
  private ws: WebSocketManager | null = null;
  private _onVapidPublicKey: ((key: string) => void) | null = null;
  private _onScanProgress: ((progress: string) => void) | null = null;
  private _onScanResult: ((result: ScanResultMessage) => void) | null = null;
  private _onDataHistoryLoaded: (() => void) | null = null;
  private _onSearchDataDone: ((results: DataEntity[]) => void) | null = null;
  private _onSearchIndicatorsDone: ((results: IndicatorDefinition[]) => void) | null = null;
  private _onPromptChunk: ((chunk: string) => void) | null = null;
  private _onCalculatedIndicatorInputs: ((message: IndicatorInputsMessage) => void) | null = null;
  private _dataHistory: HistoryRequest[] = [];
  private _indicatorHistory: HistoryRequest[] = [];

  constructor(chart: ChartContext, config: DataProviderConfig) {
    this.chart = chart;
    this.config = config;
    this._updateDataCount();
    this._onReady = [];
    this._connected = false;
    this._onConnect = [];
    this._onUpdated = [];
    this._onData = {};
    this._onIndicatorData = {};
    this.keyToData = {};
    this.keyToMetadata = {};
    this.keyToAxis = {};
    this.dividers = {};
    this.dividersPerAxis = {};
    this.data = null;
    this.interval = "1h";
    this.subscription = null;
    this.disable = false;
    this._indicatorsOnDataInitAdded = false;
    this.indicatorsToAddOnDataInit = [];

    if (config && config.data) {
      // extract interval
      for (let i = 0; i < this.config.data!.length; i++) {
        // on init, define interval
        const d = this.config.data![i];
        if ("interval" in d && d.interval) {
          this.interval = d.interval;
          break;
        }
      }
    } else if (config) {
      this.config.data = [];
    }

    if (!this.interval) {
      this.interval = "1h"; // if no interval is specified
    }

    if (config && config.url) {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      this.config.full_url = `${protocol}//${config.url}/websocket/`;
      this.initServerConnection();
    }
  }

  /**
   * Replaces the chart's drawing annotations with the ones the backend sent.
   *
   * The wire shape is the serialized form SaveHandler.unserializeDrawing reads
   * (see serializeDrawing in chart/save.ts), so the payload is passed through
   * untyped and re-typed there rather than re-described here.
   */
  prepareAnnotations(annotations: SerializedDrawingPaneData[]): void {
    this.chart.drawingData =
      this.chart.saveHandler?.unserializeDrawing(annotations) ?? [];
  }

  prepareData(data: CandleRow[] | null): PreparedData {
    let newIndexesAdded = 0;
    let shift = 0;

    // Keep only items with a defined, non-null "date"
    data = (data || []).filter((item) => (item?.date == null ? false : true));

    // Initialize or update the dateToIndexMap and data array
    if (!this.data) {
      this.dateToIndexMap = new Map();
      this.data = [];
    }

    // Extract existing dates
    const existingDates = new Set(this.dateToIndexMap.keys());

    // New data map to quickly lookup new data by date
    const dateToDataMap = new Map<string, CandleRow>();
    data.forEach((d) => dateToDataMap.set(d.date, d));

    // Create a combined set of all dates and sort them
    const allDates = new Set([...dateToDataMap.keys(), ...existingDates]);
    const sortedDates = Array.from(allDates).sort(); // should be sorted already

    // Create new arrays for the sorted data and index map
    const mergedData: DataPoint[] = new Array(sortedDates.length);
    const newDateToIndexMap = new Map<string, number>();

    // Determine updated keys
    let keysUpdated: string[] = [];
    if (data.length) {
      keysUpdated = Object.keys(data[0]).filter(
        (k) => !["date", "_date", "_dateObj"].includes(k),
      );
    }
    let newKeys: string[] = [];
    for (let i = 0; i < keysUpdated.length; i++) {
      if (this.data && !(keysUpdated[i] in this.data)) {
        newKeys.push(keysUpdated[i]);
      }
    }
    for (let i = 0; i < this.chart.panes.length; i++) {
      for (let j = 0; j < this.chart.panes[i].metadata.length; j++) {
        const meta = this.chart.panes[i].metadata[j];
        for (let k = 0; k < meta.dataKeys.length; k++) {
          const dataKey = meta.dataKeys[k].dataKey;
          const yAxis = meta.dataKeys[k].yAxis;
          this.keyToAxis[dataKey] = yAxis;
        }
      }
    }

    // set dividers
    this.setDividers(data);
    let newData;

    // Merge data based on sorted dates
    sortedDates.forEach((date, index) => {
      newDateToIndexMap.set(date, index);

      const existingIndex = this.dateToIndexMap.get(date);
      newData = dateToDataMap.get(date);

      if (newData !== undefined) {
        newData = this.divide(newData, keysUpdated);
      }

      if (existingIndex !== undefined && this.data && this.data[existingIndex]) {
        if (newData !== undefined) {
          mergedData[index] = {
            ...this.data[existingIndex],
            ...newData,
            date: index,
            _date: date,
            _dateObj: Utils.toDate(date),
          };
          const newKeys = Object.keys(newData);
          if (!(newKeys[newKeys.length - 1] in this.data[existingIndex])) {
            newIndexesAdded++;
          }
        } else {
          mergedData[index] = {
            ...this.data[existingIndex],
            date: index,
            _date: date,
            _dateObj: Utils.toDate(date),
          };
        }
        this.data[existingIndex] = undefined as unknown as DataPoint; // release memory
      } else if (newData !== undefined) {
        mergedData[index] = {
          ...newData,
          date: index,
          index: index,
          _date: date,
          _dateObj: Utils.toDate(date),
        };
        newIndexesAdded++;
        shift++;
      }
    });

    // Update internal state with the merged and sorted data
    this.data = mergedData;
    this.dateToIndexMap = newDateToIndexMap;

    return { data: this.data, newIndexesAdded, shift, keysUpdated, newKeys };
  }

  revertDivision(datapoint: DataPoint, keys: string[], copyData = true): DataPoint {
    // Copy the datapoint if copyData is true
    const targetDatapoint = copyData ? { ...datapoint } : datapoint;

    keys.forEach((key) => {
      if (
        key in targetDatapoint &&
        targetDatapoint[key] != null &&
        !isNaN(targetDatapoint[key] as number) &&
        key in this.dividers
      ) {
        targetDatapoint[key] = this.preciseMultiply(
          datapoint[key] as number,
          this.dividers[key],
        );
      }
    });

    return targetDatapoint;
  }

  divide(datapoint: CandleRow, keysUpdated: string[]): CandleRow {
    keysUpdated.forEach((key) => {
      if (
        key in datapoint &&
        datapoint[key] != null &&
        !isNaN(datapoint[key] as number) &&
        key in this.dividers
      ) {
        datapoint[key] = this.preciseDivide(datapoint[key] as number, this.dividers[key]);
      }
    });
    return datapoint;
  }

  preciseDivide(a: number, b: number): number {
    if (!b) return a;
    if (!a) return 0;

    if (b === 0) throw new Error("Division by zero is not allowed");

    // Helper function to get the number of decimal places
    function getDecimalPlaces(num: number): number {
      const match = ("" + num).match(/(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
      if (!match) {
        return 0;
      }
      return Math.max(
        0,
        (match[1] ? match[1].length : 0) - (match[2] ? +match[2] : 0),
      );
    }

    const dpA = getDecimalPlaces(a);
    const dpB = getDecimalPlaces(b);

    // Convert a and b to integers to avoid floating-point errors
    const numerator = Math.round(a * Math.pow(10, dpA));
    const denominator = Math.round(b * Math.pow(10, dpB));

    let result;
    const exponentDiff = dpB - dpA;

    if (exponentDiff >= 0) {
      // When the exponent difference is positive or zero
      result = (numerator / denominator) * Math.pow(10, exponentDiff);
    } else {
      // When the exponent difference is negative
      result = numerator / denominator / Math.pow(10, -exponentDiff);
    }

    /* --- trim IEEE-754 noise ---------------------------------- */
    // IEEE-754 double precision keeps ~15-17 significant figures.
    // Using toPrecision removes the trailing 1 (or 9) artefacts.
    return +result.toPrecision(15);
  }

  preciseMultiply(a: number, b: number): number {
    if (!b) return a;
    if (!a) return 0;

    const aStr = Utils.toFullNumberString(a);
    const bStr = Utils.toFullNumberString(b);

    // Split into integer and fractional parts or set fractional part to empty string
    const [aInt, aFrac = "0"] = aStr.includes(".")
      ? aStr.split(".")
      : [aStr, "0"];
    const [bInt, bFrac = "0"] = bStr.includes(".")
      ? bStr.split(".")
      : [bStr, "0"];

    // Concatenate integer and fractional parts to form whole numbers as strings
    const fullA = aInt + aFrac;
    const fullB = bInt + bFrac;

    // Calculate total number of decimal places in both numbers
    const totalDecimals = aFrac.length + bFrac.length;

    // Convert to BigInt for precise integer multiplication
    const fullABigInt = BigInt(fullA);
    const fullBBigInt = BigInt(fullB);

    // Multiply the two integers
    const result = fullABigInt * fullBBigInt;

    // Convert result to string
    let resultStr = result.toString();

    // Insert the decimal point in the correct position if needed
    if (totalDecimals > 0) {
      const integerPartLength = resultStr.length - totalDecimals;
      if (integerPartLength > 0) {
        resultStr =
          resultStr.slice(0, integerPartLength) +
          "." +
          resultStr.slice(integerPartLength);
      } else {
        resultStr = "0." + "0".repeat(-integerPartLength) + resultStr;
      }
    }

    // Remove any unnecessary trailing zeros and adjust if decimal point is at end
    return +resultStr.replace(/\.?0+$/, "");
  }

  setKeysToAxisBasedOnIndicatorSettings(options: IndicatorRenderSettings): void {
    const indicatorId = options.indicatorId;
    const outputs = options.indicator.details?.outputs ?? [];
    for (let j = 0; j < outputs.length; j++) {
      const dataKey = outputs[j].name;
      const baseKey = `${indicatorId}-${dataKey}`;
      this.keyToAxis[baseKey] = outputs[j].y_axis;
    }
  }

  setDividers(data: CandleRow[]): void {
    // To prevent display errors at high values, we must account for the 16-bit unsigned integer limit of 65,535.
    // Values exceeding this limit, such as 65,536, wrap around to 0.
    // To address this, we use a divider to scale down values received from the server, ensuring accurate display on the chart.

    const keys =
      data.length > 0
        ? Object.keys(data[0]).filter(
            (k) => !["date", "_date", "_dateObj"].includes(k),
          )
        : [];

    keys.forEach((key) => {
      // If a divider already exists for the key, skip further processing
      if (this.dividers[key] != null) {
        return;
      }

      let maxValue = -Infinity;
      let minValue = Infinity;

      // Iterate through the data to find the maximum value for the key
      for (let i = 0; i < data.length; i++) {
        const value = data[i][key];
        if (value != null && !isNaN(value as number)) {
          maxValue = Math.max(maxValue, Number(value));
          minValue = Math.min(minValue, Number(value));
        }
      }

      // Determine the divider based on the maximum value found
      // const axis = this.keyToAxis[key];

      // Iterate over the configured keys and pick the first one that
      // is a prefix of the incoming `key`.
      const matchedKey = Object.keys(this.keyToAxis).find(
        (mappingKey) =>
          key.startsWith(mappingKey) || key.includes(mappingKey + "-"),
      );

      const axis = matchedKey ? this.keyToAxis[matchedKey] : undefined;

      if (axis) {
        if (this.dividersPerAxis[axis]) {
          this.dividers[key] = this.dividersPerAxis[axis];
        } else {
          this.dividersPerAxis[axis] = this.determineDivider(
            maxValue,
            minValue,
            null,
          );
          this.dividers[key] = this.dividersPerAxis[axis];
        }
      } else {
        this.dividers[key] = this.determineDivider(maxValue, minValue, null);
      }

      // if (this.dividers[key]) {
      //     console.log(`${key}'s divider ${this.dividers[key]} (example value ${minValue} transformed to ${this.preciseDivide(minValue, this.dividers[key])})`);
      // }
    });
  }

  // Groups adjacent base-10 exponents into buckets of size 2:
  // ... {-4,-3}, {-2,-1}, {0}, {1,2}, {3,4}, {5,6}, ...
  // Rule:
  // - If values are within one exponent step of an existing divider's bucket, keep it.
  // - If they drift by 2 or more, move to the new bucket.
  // - Without an existing divider, pick the bucket based on the largest magnitude.
  determineDivider(maxValue: number, minValue: number, existingDivider: number | null): number {
    // Collect finite, non-zero magnitudes from inputs
    const vals = [maxValue, minValue]
      .map((v) => (Number.isFinite(v) ? Math.abs(v) : NaN))
      .filter((v) => Number.isFinite(v) && v !== 0);

    // If no usable values, or only zeros, default to 1
    if (vals.length === 0) return 1;

    // Get order-of-magnitude exponent via toExponential (robust around exact powers of 10)
    const toExp = (v: number): number => {
      // v > 0 assumed
      const parts = v.toExponential().split("e");
      return parseInt(parts[1]!, 10);
    };

    // Compute the exponent for the largest magnitude in the dataset
    const maxMag = Math.max(...vals);
    const eMax = toExp(maxMag);

    // Map an exponent to its 2-wide "anchor" bucket:
    // positives: 2->1, 4->3, 6->5; negatives: -2->-1, -4->-3; zero stays 0
    const anchorExp = (e: number): number => {
      if (e === 0) return 0;
      if (e > 0) return e % 2 === 0 ? e - 1 : e;
      // e < 0
      return e % 2 === 0 ? e + 1 : e;
    };

    const newAnchor = anchorExp(eMax);

    // If we have an existing divider, apply hysteresis:
    // keep current divider if the new bucket is at most one bucket away.
    if (existingDivider !== null && Number.isFinite(existingDivider) && existingDivider !== 0) {
      const eCur = toExp(Math.abs(existingDivider));
      const curAnchor = anchorExp(eCur);
      if (Math.abs(newAnchor - curAnchor) <= 1) {
        return existingDivider;
      }
    }

    // Otherwise, adopt the bucket implied by current data
    return Math.pow(10, newAnchor);
  }

  oldDetermineDivider(_maxValue: number, _minValue: number): number {
    return 1;
    // Disabled, reason:
    // 1. Mobile uses svg, so no webgl optimization needed
    // 2. Estimation did not work as expected for ranges around 7000 and around 13000, which
    //    should be the same divider, but it is not
    /* eslint-disable no-unreachable */
    // let divider = null; // Default value

    // if (maxValue >= 1) {
    //   // Handle values equal to or greater than 1 to bring them to a suitable scale
    //   let maxString = maxValue.toExponential();
    //   let maxExponent = parseInt(maxString.split("e+")[1] || 0);

    //   // Adjust the exponent to scale number around 1
    //   divider = Math.pow(10, maxExponent);
    // } else if (minValue < 1) {
    //   // Handle values between 0 and 1 (exclusive) by finding the proper negative exponent
    //   let minString = minValue.toExponential();
    //   let minExponent = parseInt(minString.split("e-")[1] || 0);

    //   divider = Math.pow(10, -minExponent);
    // }

    // return divider;
    /* eslint-enable no-unreachable */
  }

  dataCount = 0;

  _updateDataCount(): void {
    // Count of data sources; DataHandler.onData reads this to decide whether
    // the cache can be updated partially or must be fully rebuilt (the old
    // JS implementation counted `type: "data"` entries on every addData).
    if (this.config?.data && Array.isArray(this.config.data)) {
      this.dataCount = this.config.data.filter(
        (object) => object.type === "data",
      ).length;
    }
  }

  /**
   * The row count to ask the backend for when a subscription does not name
   * one. The backend defaults a data subscription to 300 rows; this mirrors
   * that so a freshly added pane requests the same window either way.
   */
  count(): number {
    return this.data && this.data.length > 0 ? this.data.length : DEFAULT_DATA_COUNT;
  }

  getVapidPublicKey(onVapidPublicKey: (key: string) => void): void {
    this._onVapidPublicKey = onVapidPublicKey;

    this.ws!.sendMessage(JSON.stringify([{ type: "vapid_public_key" }]));
  }

  scan(data: Record<string, unknown>, onProgress: (progress: string) => void, onResult: (result: ScanResultMessage) => void): void {
    this._onScanProgress = onProgress;
    this._onScanResult = onResult;
    let d = JSON.parse(JSON.stringify(data));
    d.type = "scan";
    this.ws!.sendMessage(JSON.stringify([d]));
  }

  scanStop(): void {
    const d = { type: "scan_stop" };
    this.ws!.sendMessage(JSON.stringify([d]));
  }

  addAlert(data: Record<string, unknown>): void {
    let d = JSON.parse(JSON.stringify(data));
    d.type = "alert";
    d.subscription = this.subscription;
    this.ws!.sendMessage(JSON.stringify([d]));
  }

  addData(data: DataProviderEntry, onData: DataSubscriptionCallback): void {
    // new data
    // The data_init handler looks callbacks up by `source-name-data`, so the
    // key here must be built the same way. Indicators never go through this
    // path (addIndicator stores them by id), but the union type still demands
    // narrowing before the bracket access.
    const source = data.type === "data" ? data.source : data.id;
    const name = data.type === "data" ? data.name : "";
    this._onData[`${source}-${name}-${data.type}`] = onData;
    this.config.data!.push(data);
    this._updateDataCount();
    let d = JSON.parse(JSON.stringify(data)); // deep copy
    if (!d.count) {
      d.count = this.data && this.data.length ? this.data.length : 300;
    }
    this.ws!.sendMessage(JSON.stringify([d]));
  }

  addIndicator(data: IndicatorRequest, onData: DataSubscriptionCallback): void {
    // new data
    this._onIndicatorData[data.id] = onData;

    this.config.data!.push(data);
    let d = JSON.parse(JSON.stringify(data));
    d.range = this.data && this.data.length > 0
      ? [this.data[0]._date, this.data[this.data.length - 1]._date]
      : null;
    this.ws!.sendMessage(JSON.stringify([d]));
  }

  addIndicatorsOnDataInit(): void {
    for (let i = 0; i < this.indicatorsToAddOnDataInit.length; i++) {
      const item = this.indicatorsToAddOnDataInit[i];
      const render = item.render;
      if (!item.indicator || !item.inputs || !item.dataMap || !render) {
        continue;
      }
      this.chart.operationsHandler?.addIndicator(
        item.indicator,
        render.paneIdx,
        item.inputs,
        render.axesMap,
        render.scalesMap,
        item.dataMap,
        render.colorMap,
      );
    }
  }

  initServerConnection(): void {
    this.ws = new WebSocketManager(this.config.full_url ?? "", () => {
      console.log("WebSocket connection established");
      this.connected();
      const datas: DataSubscription[] = [];
      for (let i = 0; i < this.config.data!.length; i++) {
        const item = this.config.data![i];
        if (item.type === "data") {
          datas.push(item);
        }

        if (item.type === "indicator") {
          this.indicatorsToAddOnDataInit.push(item);
        }
      }
      this.ws!.sendMessage(JSON.stringify(datas));
    });

    this.ws!.onMessage((message: BackendMessage) => {
      if (this.disable) {
        return;
      }

      const wasNotReady = this.data === null;
      let cbKey: string | undefined;
      let obj: PreparedData | undefined;
      let loaded: boolean | undefined;
      switch (message.type) {
        case "data_history":
          loaded = true;
          for (let i = 0; i < this._dataHistory.length; i++) {
            const h = this._dataHistory[i];
            if (
              !h.loaded &&
              message.source === h.source &&
              message.name === h.name &&
              message.interval === h.interval
            ) {
              h.loaded = true;
            }
            if (!h.loaded) {
              loaded = false;
            }
          }

          obj = this.prepareData(message.data as CandleRow[] | null);

          this.updated(
            obj.keysUpdated,
            obj.newIndexesAdded,
            undefined,
            obj.shift,
            undefined,
          );
          if (loaded && this._onDataHistoryLoaded) {
            this._onDataHistoryLoaded();
            this._onDataHistoryLoaded = null;
          }
          break;

        case "indicator_history":
          loaded = true;
          for (let i = 0; i < this._indicatorHistory.length; i++) {
            const h = this._indicatorHistory[i];
            if (!h.loaded && message.id === h.id) {
              h.loaded = true;
            }
            if (!h.loaded) {
              loaded = false;
            }
          }

          obj = this.prepareData(message.data as CandleRow[] | null);

          this.updated(
            obj.keysUpdated,
            obj.newIndexesAdded,
            undefined,
            obj.shift,
            undefined,
          );
          if (loaded) {
            this.loadingHistory = false;
          }
          break;

        case "indicator_init": {
          obj = this.prepareData(message.data as CandleRow[] | null);
          if (message.annotations) {
            // The backend accepts either a single pane's worth or an
            // (outputs, annotations) tuple (handlers.py:397), so the payload
            // is narrowed here rather than described on the wire type.
            const stored = message.annotations as SerializedDrawingPaneData[] | { annotations?: unknown };
            if (Array.isArray(stored)) {
              this.prepareAnnotations(stored);
            } else if (Array.isArray(stored.annotations)) {
              this.prepareAnnotations(stored.annotations as SerializedDrawingPaneData[]);
            }
          }
          cbKey = `${message["id"]}`;

          if (this._onIndicatorData[cbKey]) {
            const cb = this._onIndicatorData[cbKey];
            delete this._onIndicatorData[cbKey];

            cb(obj.newKeys);
          }

          this.updated(
            obj.keysUpdated,
            obj.newIndexesAdded,
            undefined,
            obj.shift,
            true, // new keys
          );

          break;
        }

        case "data_init":
          if (message.data.length === 0) {
            // TODO: This causes strange behavior in various cases
            // So now just handling one case, when the user loads empty chart
            // and no data is returned, which removes it from data and new pane

            // remove from data arr
            this.config.data = this.config.data!.filter((item) => {
              if (
                item.type === "data" &&
                item.source === message.source &&
                item.name === message.name &&
                item.interval === message.interval
              ) {
                return false;
              } else {
                return true;
              }
            });

            // remove pane
            for (let i = 0; i < this.chart.panes.length; i++) {
              const pane = this.chart.panes[i];
              let keysMatching = 0;
              let allKeys = 0;

              for (let j = 0; j < pane.metadata.length; j++) {
                const meta = pane.metadata[j];
                allKeys += meta.dataKeys.length;

                for (let k = 0; k < meta.dataKeys.length; k++) {
                  const dk = meta.dataKeys[k];
                  if (
                    dk["dataKey"].includes(
                      `${message.source}-${message.name}-${message.interval}`,
                    )
                  ) {
                    keysMatching += 1;
                  }
                }
              }
              if (keysMatching === allKeys) {
                this.chart.operationsHandler?._removePane(i, true);
                break;
              }
            }

            this.chart.DOMHandler?.controls.addWindow();
            console.error("No data.");
          }

          if (message.data.length > 0) {
            if (message.metadata) {
              this.keyToMetadata[`${message["source"]}-${message["name"]}`] =
                message.metadata;
            }

            for (const key of Object.keys(message.data[0])) {
              const _key = key.slice(0);
              this.keyToData[key] = {
                source: message.source,
                name: message.name,
                interval: message.interval,
                key: _key.replace(
                  `${message.source}-${message.name}-${message.interval}-`,
                  "",
                ),
              };
            }
            obj = this.prepareData(message.data as CandleRow[] | null);

            cbKey = `${message["source"]}-${message["name"]}-data`;

            if (this._onData[cbKey]) {
              const cb = this._onData[cbKey];
              delete this._onData[cbKey];

              cb();
            }

            if (!wasNotReady) {
              this.updated(
                obj.keysUpdated,
                obj.newIndexesAdded,
                undefined,
                obj.shift,
                true, // new keys
              );
            }
          }

          if (!this._indicatorsOnDataInitAdded) {
            this._indicatorsOnDataInitAdded = true;
            this.addIndicatorsOnDataInit();
          }

          break;

        case "data_update":
        case "indicator_update": {
          if (!this.data) {
            return;
          }

          const row = message.data as CandleRow;
          const updatedKeys = Object.keys(row).filter(
            (k) => !["date", "_date", "_dateObj"].includes(k),
          );
          if (updatedKeys.length === 0) {
            return;
          } // no update

          const divided = this.divide(row, updatedKeys);

          let right = 0;

          // The wire row carries its timestamp as a string; the indexed rows
          // carry it as their position in the data array. Match on the last
          // few rows so an out-of-order increment still lands in place.
          let idx = this.data.length - 1;
          let matched = false;
          for (
            let k = this.data.length - 1;
            k >= Math.max(0, this.data.length - 33);
            k--
          ) {
            if (this.data[k]._date === divided.date) {
              matched = true;
              idx = k;
              break;
            }
          }

          const wireDate = divided.date;
          const indexed: DataPoint = {
            ...divided,
            date: idx,
            index: idx,
            _date: wireDate,
            _dateObj: Utils.toDate(wireDate),
          };

          if (matched) {
            this.data[idx] = Object.assign(this.data[idx], indexed);
          } else {
            right = 1;
            this.data.push(indexed);
          }

          this.updated(updatedKeys, undefined, right, undefined, undefined);
          break;
        }

        case "indicator_inputs":
          if (this._onCalculatedIndicatorInputs) {
            this._onCalculatedIndicatorInputs(message);
          }
          break;

        case "scan_progress":
          if (this._onScanProgress) {
            this._onScanProgress(message.message);
          }
          break;

        case "scan_result":
          if (this._onScanResult) {
            this._onScanResult(message);
          }
          break;

        case "search_indicators_done":
          if (this._onSearchIndicatorsDone) {
            this._onSearchIndicatorsDone(message.results);
          }
          break;

        case "search_data_done":
          if (this._onSearchDataDone) {
            this._onSearchDataDone(message.results);
          }
          break;

        case "vapid_public_key":
          if (this._onVapidPublicKey) {
            this._onVapidPublicKey(message.vapid_public_key);
          }
          break;

        case "prompt_response":
          if (message.response && this._onPromptChunk) {
            this._onPromptChunk(message.response);
          }
          break;
        case "notification":
          alert(message.message);
          break;
      }

      const isReady = this.data !== null;
      if (wasNotReady && isReady) {
        this.ready();
      }
    });
  }

  disableEvents(): void {
    this.disable = true;
  }

  enableEvents(): void {
    this.disable = false;
  }

  /**
   * Closes the underlying websocket.
   *
   * The socket is private to this class; SaveHandler closes it before
   * reloading a chart (see chart/save.ts loadChart), so the close is exposed
   * through this method rather than reaching across the object boundary.
   */
  close(): void {
    this.ws?.close();
    this.ws = null;
  }

  prompt(
    conversationId: string,
    description: string,
    prompt: string,
    img: string | null,
    onChunk: (chunk: string) => void,
  ): void {
    this._onPromptChunk = onChunk;
    this.ws!.sendMessage(
      JSON.stringify([
        {
          type: "prompt",
          conversation_id: conversationId,
          description,
          prompt,
          img,
        },
      ]),
    );
  }

  reply(conversationId: string, prompt: string, onChunk: (chunk: string) => void): void {
    this._onPromptChunk = onChunk;
    this.ws!.sendMessage(
      JSON.stringify([
        {
          type: "prompt_reply",
          conversation_id: conversationId,
          prompt,
        },
      ]),
    );
  }

  searchData(search: string, onSearchDone: (results: DataEntity[]) => void): void {
    this._onSearchDataDone = onSearchDone;
    this.ws!.sendMessage(
      JSON.stringify([
        {
          type: "search_data",
          search,
        },
      ]),
    );
  }
  searchIndicators(search: string, onSearchDone: (results: IndicatorDefinition[]) => void): void {
    this._onSearchIndicatorsDone = onSearchDone;
    this.ws!.sendMessage(
      JSON.stringify([
        {
          type: "search_indicators",
          search,
        },
      ]),
    );
  }

  history(domain: number): void {
    if (this.loadingHistory || !this.config || !this.config.url) {
      return;
    }
    this.loadingHistory = true;
    this.dataHistory(domain, this.indicatorHistory.bind(this));
  }

  dataHistory(domain: number, onLoaded: () => void): void {
    const dataConfig = JSON.parse(JSON.stringify(this.config.data));
    const h: HistoryRequest[] = [];
    const count = Math.round(Math.abs(domain));
    for (let i = 0; i < dataConfig.length; i++) {
      const d = dataConfig[i];
      if (d.type === "data") {
        d.type = "data_history";
      } else {
        continue;
      }
      let found = false;
      for (let j = 0; j < this.data!.length; j++) {
        for (let k of Object.keys(this.data![j])) {
          if (
            this.data![j][k] &&
            k.startsWith(`${d.source}-${d.name}-${d.interval}`)
          ) {
            d.end = this.data![j]._date;
            d.count = j + count;
            found = true;
            break;
          }
          if (found) break;
        }
        if (found) break;
      }
      h.push(d);
    }

    this._dataHistory = h;
    this._onDataHistoryLoaded = onLoaded;

    this.ws!.sendMessage(JSON.stringify(h));
  }
  indicatorHistory(): void {
    const dataConfig = JSON.parse(JSON.stringify(this.config.data));
    const h: HistoryRequest[] = [];
    for (let i = 0; i < dataConfig.length; i++) {
      const d = dataConfig[i];
      if (d.type === "indicator") {
        d.type = "indicator_history";
      } else {
        continue;
      }
      let found = false;
      for (let j = 0; j < this.data!.length; j++) {
        for (let k of Object.keys(this.data![j])) {
          if (this.data![j][k] && k.startsWith(d.id)) {
            d.end = this.data![j]._date;
            found = true;
            break;
          }
          if (found) break;
        }
        if (found) break;
      }

      d.range = [
        this.data![0]._date,
        d.end ? d.end : this.data![this.data!.length - 1]._date,
      ];
      h.push(d);
    }

    if (h.length) {
      this._indicatorHistory = h;
      this.ws!.sendMessage(JSON.stringify(h));
    } else {
      this.loadingHistory = false;
    }
  }

  optimizeIndicatorParams(data: Record<string, unknown>, _onCalculatedIndicatorInputs: (message: IndicatorInputsMessage) => void): void {
    this._onCalculatedIndicatorInputs = _onCalculatedIndicatorInputs;
    data.type = "optimize_indicator_params";
    this.ws!.sendMessage(JSON.stringify([data]));
  }

  onConnect(fn: () => void): void {
    if (this._connected) {
      fn();
    } else {
      this._onConnect.push(fn);
    }
  }

  connected(): void {
    for (let i = 0; i < this._onConnect.length; i++) {
      this._onConnect[i]();
    }
    this._connected = true;
    this._onConnect = [];
  }

  onReady(fn: () => void): void {
    this._onReady.push(fn);
    if (this.data !== null) {
      this.ready();
    }
  }

  ready(): void {
    for (let i = 0; i < this._onReady.length; i++) {
      this._onReady[i]();
    }
  }

  onUpdated(fn: (keys: string[] | undefined, left: number | undefined, right: number | undefined, shift: number | undefined, addedKeys?: boolean) => void): void {
    this._onUpdated.push(fn);
    if (this.data !== null) {
      this.updated(undefined, undefined, undefined, undefined, undefined);
    }
  }

  updated(keys: string[] | undefined, left: number | undefined, right: number | undefined, shift: number | undefined, addedKeys?: boolean): void {
    for (let i = 0; i < this._onUpdated.length; i++) {
      this._onUpdated[i](keys, left, right, shift, addedKeys);
    }
  }
}
