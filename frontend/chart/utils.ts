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
import type { BackendDate, DataPoint } from "../types/backend";

export class Utils {
  static canvas: HTMLCanvasElement = document.createElement("canvas");

  // Turns a wire date string into a Date whose local-time fields are the
  // wall-clock fields of that string. The chart reads those fields back
  // through the UTC accessors (see CustomTickDateFormatter.makeUTC), so the
  // parse must not apply a timezone shift of its own.
  // Accepts "YYYY-MM-DD HH:MM:SS", "YYYY-MM-DDTHH:MM:SS[.sss][Z|+HH:MM]"
  // and anything Date can parse; returns null rather than undefined when the
  // string carries no date, so callers get one falsy value to check for.
  static toDate(d: unknown): Date | null {
    if (typeof d !== "string") {
      return null;
    }
    const parts = d.match(
      /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?/,
    );
    if (parts) {
      return new Date(
        Number(parts[1]),
        Number(parts[2]) - 1,
        Number(parts[3]),
        Number(parts[4]),
        Number(parts[5]),
        parts[6] ? Number(parts[6]) : 0,
      );
    }
    const parsed = new Date(d);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  static toAlphanumeric(name: string): string {
    return name.replace(/[^a-zA-Z0-9]/g, "_");
  }

  static getTextHeight(text: string, font: string): number {
    const context = Utils.canvas.getContext("2d");
    if (!context) {
      return 12;
    }
    context.font = font;
    const metrics = context.measureText(text);
    const fontBoundingBoxAscent = metrics.fontBoundingBoxAscent;
    if (fontBoundingBoxAscent !== undefined) {
      return fontBoundingBoxAscent;
    } else {
      console.log("fontBoundingBoxAscent is not supported.");
      return 12;
    }
  }

  static getTextWidth(text: string | number, font: string): number {
    const str = text.toString() + "00";
    const context = Utils.canvas.getContext("2d");
    if (!context) {
      return 0;
    }
    context.font = font;
    const metrics = context.measureText(str);
    return metrics.width;
  }

  static formatFloat(f: unknown, precision: number): string {
    // Ensure precision is a non-negative integer
    if (precision < 0) {
      throw new Error("Precision must be a non-negative integer");
    }

    // Convert the input to a float
    const num = parseFloat(String(f));
    if (isNaN(num)) {
      return String(f);
    }

    // Use toFixed to format the float to the specified precision
    let str = num.toFixed(precision);

    // Remove trailing zeros after the decimal point, if any
    if (str.includes(".")) {
      str = str.replace(/\.?0+$/, "");
    }

    return str;
  }

  static toFixed(x: number): number | string {
    if (Math.abs(x) < 1.0) {
      const exponent = parseInt(x.toString().split("e-")[1], 10);
      if (exponent) {
        const precision = x.toString().split("e-")[0].length;
        x *= Math.pow(10, exponent - 1);
        return (
          "0." +
          new Array(exponent).join("0") +
          x.toString().substring(2, 2 + precision)
        );
      }
    } else {
      let exponent = parseInt(x.toString().split("+")[1], 10);
      if (exponent > 20) {
        exponent -= 20;
        x /= Math.pow(10, exponent);
        return x + new Array(exponent + 1).join("0");
      }
    }
    return x;
  }

  /**
   * Converts a CSS colour to the RGBA quad the webgl attribute buffers want.
   * An absent or unparseable colour yields the fully transparent quad, which
   * is also what a metadata block without a colour should paint.
   */
  static webglColor(identifier: string | undefined): [number, number, number, number] {
    const color = identifier === undefined ? null : d3.color(identifier);
    if (!color) {
      return [0, 0, 0, 0];
    }
    const { r, g, b, opacity } = color.rgb();
    return [r / 255, g / 255, b / 255, opacity];
  }

  static toFullNumberString(number: number): string {
    // Convert to string and check if it already doesn't use scientific notation
    if (!number.toString().includes("e")) {
      return number.toString();
    }

    // Use a large enough `toFixed` or a loop with incremented decimals
    const places = Math.max(1, Math.abs(Math.floor(Math.log10(number))));
    return number.toFixed(places);
  }

  static filterInsignificantPrecision(
    numberStr: string,
    rangeStart: number,
    rangeEnd: number,
  ): string {
    const number = parseFloat(numberStr);
    const range = Math.abs(rangeEnd - rangeStart);

    if (range === 0) {
      return Utils.toFullNumberString(number);
    }

    // Determine the range order of magnitude
    const rangeMagnitude = Math.floor(Math.log10(range));

    // Calculate number of decimal places needed
    // Ensure that 'decimalPlaces' is sufficient for small numbers
    const decimalPlaces = Math.max(0, -rangeMagnitude + 2);

    // Use Number to ensure proper numeric type conversion
    const factor = Math.pow(10, decimalPlaces);
    const roundedNumber = Math.round(number * factor) / factor;

    return Utils.toFullNumberString(roundedNumber);
  }

  static deepCopy<T>(obj: T, hash: WeakMap<object, unknown> = new WeakMap()): T {
    // Handle null or undefined
    if (obj === null || typeof obj !== "object") {
      return obj;
    }

    // Handle DataProvider and GridHandler by reference
    const className = (obj as { constructor?: { name?: string } }).constructor
      ?.name;
    if (className === "DataProvider" || className === "GridHandler") {
      return obj;
    }

    // Handle Date
    if (obj instanceof Date) {
      return new Date(obj.getTime()) as unknown as T;
    }

    // Handle Array
    if (Array.isArray(obj)) {
      const arrCopy: unknown[] = [];
      for (let i = 0; i < obj.length; i++) {
        arrCopy[i] = Utils.deepCopy(obj[i], hash);
      }
      return arrCopy as unknown as T;
    }

    // Handle Function
    if (typeof obj === "function") {
      // Arrow functions have no prototype property
      const fn = obj as unknown as { prototype?: unknown };
      if (!fn.prototype) {
        return obj;
      } else {
        return function (this: unknown, ...args: unknown[]) {
          return (obj as unknown as (...a: unknown[]) => unknown).apply(
            this,
            args,
          );
        } as unknown as T;
      }
    }

    // Avoid copying instantiated objects
    const ctor = (obj as { constructor?: unknown }).constructor;
    if (ctor !== Object) {
      return obj;
    }

    // Handle regular Object (including RegExp and others)
    if (hash.has(obj)) {
      return hash.get(obj) as T;
    }
    const objCopy: Record<string, unknown> = {};
    hash.set(obj, objCopy);
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        objCopy[key] = Utils.deepCopy(
          (obj as Record<string, unknown>)[key],
          hash,
        );
      }
    }
    return objCopy as unknown as T;
  }

  static getChange(previous: number, current: number): number {
    if (current === previous) {
      return 0.0;
    }
    if (previous === 0) {
      return 0.0;
    }
    return (Math.abs(current - previous) / previous) * 100.0;
  }

  static secondsToDhms(seconds: number | string): string {
    const total = Number(seconds);
    if (!isFinite(total) || total < 0) {
      return "";
    }
    const d = Math.floor(total / (3600 * 24));
    const h = Math.floor((total % (3600 * 24)) / 3600);
    const m = Math.floor((total % 3600) / 60);

    let dDisplay = d > 0 ? d + "d" : "";
    if (d > 0 && (h > 0 || m > 0)) {
      dDisplay += ", ";
    }
    let hDisplay = h > 0 ? h + "h" : "";
    if (h > 0 && m > 0) {
      hDisplay += ", ";
    }
    let mDisplay = m > 0 ? m + "m" : "";
    return dDisplay + hDisplay + mDisplay;
  }

  static isNumeric(str: unknown): boolean {
    if (typeof str !== "string") return false;
    if (str.trim() === "") return false;
    return !isNaN(Number(str));
  }

  static getPeriod(interval: string): number {
    const minute = 60 * 1000;
    const hour = minute * 60;
    const day = hour * 24;
    switch (interval) {
      case "1m":
        return minute * 1;
      case "3m":
        return minute * 3;
      case "5m":
        return minute * 5;
      case "15m":
        return minute * 15;
      case "30m":
        return minute * 30;
      case "1h":
        return hour;
      case "2h":
        return hour * 2;
      case "4h":
        return hour * 4;
      case "6h":
        return hour * 6;
      case "8h":
        return hour * 8;
      case "12h":
        return hour * 12;
      case "1d":
        return day;
      case "3d":
        return day * 3;
      case "1w":
        return day * 7;
      case "1M":
        return day * 30;
      default:
        // An unknown interval must not silently produce NaN downstream; the
        // caller divides by this value, so a zero period would be a division
        // by zero rather than a visible fault.
        return minute;
    }
  }

  static serializeAbsolutePoints(
    points: Record<string, [string | number, number]>,
    data: DataPoint[],
    interval: string,
  ): [BackendDate, number][] {
    const MILLISECONDS_IN_A_YEAR = 365 * 24 * 60 * 60 * 1000;
    const MAX_YEAR_DIFFERENCE = 40;
    const MAX_DIFFERENCE_MILLISECONDS =
      MAX_YEAR_DIFFERENCE * MILLISECONDS_IN_A_YEAR;
    const MIN_DIFFERENCE_MILLISECONDS =
      -MAX_YEAR_DIFFERENCE * MILLISECONDS_IN_A_YEAR;

    const parseDate = d3.timeParse("%Y-%m-%d %H:%M:%S");
    const formatDate = d3.timeFormat("%Y-%m-%d %H:%M:%S");

    const candleSizeInDate = Utils.getPeriod(interval);

    const closestAvailableX = (x: number) => {
      if (0 <= x && x < data.length) {
        return { closestX: Math.floor(x), diffX: x - Math.floor(x) };
      } else if (x < 0) {
        return { closestX: 0, diffX: x };
      } else if (x >= data.length) {
        return { closestX: data.length - 1, diffX: x - (data.length - 1) };
      }
      return { closestX: 0, diffX: 0 };
    };

    const translated: [BackendDate, number][] = [];
    for (const j of Object.keys(points)) {
      const pt = points[j];
      const x = closestAvailableX(Number(pt[0]));
      const xDifference = x.diffX;
      let xDifferenceDate = xDifference * candleSizeInDate;

      // Limit xDifferenceDate to a maximum of 40 years and a minimum of -40 years
      if (xDifferenceDate > MAX_DIFFERENCE_MILLISECONDS) {
        xDifferenceDate = MAX_DIFFERENCE_MILLISECONDS;
      } else if (xDifferenceDate < MIN_DIFFERENCE_MILLISECONDS) {
        xDifferenceDate = MIN_DIFFERENCE_MILLISECONDS;
      }

      const baseDate = parseDate(data[x.closestX]?._date);
      if (!baseDate) {
        continue;
      }
      const xDateWithDiff = new Date(
        baseDate.getTime() + xDifferenceDate,
      );
      translated.push([formatDate(xDateWithDiff), pt[1]]);
    }
    return translated;
  }

  static unserializeRelativePoints(
    points: Record<string, [string | number, number]>,
    data: DataPoint[],
    interval: string,
    divider: (value: number) => number,
  ): [number, number][] {
    const parseDate = d3.timeParse("%Y-%m-%d %H:%M:%S");

    const candleSizeInDate = Utils.getPeriod(interval);

    const closestAvailableDate = (date: string) => {
      const inputDate = parseDate(date);
      if (!inputDate) {
        return null;
      }
      let closestDate: Date | null = null;
      let closestIndex = -1;
      let minDiff = Infinity;

      data.forEach((item, index) => {
        const itemDate = parseDate(item._date);
        if (!itemDate) {
          return;
        }
        const diff = inputDate.getTime() - itemDate.getTime();

        if (Math.abs(diff) < Math.abs(minDiff)) {
          closestDate = itemDate;
          closestIndex = index;
          minDiff = diff;
        }
      });

      if (closestDate !== null) {
        const matched: Date = closestDate;
        return {
          x: closestIndex,
          diffDate: inputDate.getTime() - matched.getTime(),
        };
      }
      return null;
    };

    const translated: [number, number][] = [];
    for (const j of Object.keys(points)) {
      const pt = points[j];

      const x = closestAvailableDate(String(pt[0]));
      if (!x) {
        continue;
      }

      const xVal = x.x + x.diffDate / candleSizeInDate;
      translated.push([xVal, divider(pt[1])]);
    }
    return translated;
  }

  static replaceInObject<T>(
    obj: T,
    oldStr: string,
    newStr: string,
    visited: Map<object, unknown> = new Map(),
  ): T {
    if (typeof obj === "string") {
      return (
        obj.includes(oldStr) ? obj.replace(oldStr, newStr) : obj
      ) as unknown as T;
    }
    if (typeof obj !== "object" || obj === null) {
      return obj;
    }
    if (visited.has(obj)) {
      return visited.get(obj) as T;
    }

    if (Array.isArray(obj)) {
      const newArr = obj.map((item) =>
        Utils.replaceInObject(item, oldStr, newStr, visited),
      );
      visited.set(obj, newArr);
      return newArr as unknown as T;
    }

    const source = obj as Record<string, unknown>;
    const newObj: Record<string, unknown> = {};
    visited.set(obj, newObj);
    for (const key in source) {
      const newKey = key.includes(oldStr) ? key.replace(oldStr, newStr) : key;
      newObj[newKey] = Utils.replaceInObject(
        source[key],
        oldStr,
        newStr,
        visited,
      );
    }
    return newObj as unknown as T;
  }

  static replaceAllInObj<T>(
    obj: T,
    targetValue: string,
    replacementValue: string,
    visited: Map<object, unknown> = new Map(),
  ): T {
    if (typeof obj !== "object" || obj === null) {
      if (typeof obj === "string") {
        return obj.replace(new RegExp(targetValue, "g"), replacementValue) as unknown as T;
      }
      return obj === targetValue ? (replacementValue as unknown as T) : obj;
    }
    if (visited.has(obj)) {
      return visited.get(obj) as T;
    }

    const result = (Array.isArray(obj) ? [] : {}) as Record<string, unknown>;
    visited.set(obj, result);

    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      const newKey = key === targetValue ? replacementValue : key;
      if (typeof value === "string") {
        result[newKey] = value.replace(
          new RegExp(targetValue, "g"),
          replacementValue,
        );
      } else {
        result[newKey] = Utils.replaceAllInObj(
          value,
          targetValue,
          replacementValue,
          visited,
        );
      }
    }

    return result as unknown as T;
  }

  static replaceExactInObj<T>(
    obj: T,
    targetValue: string,
    replacementValue: string,
    visited: Map<object, unknown> = new Map(),
  ): T {
    if (typeof obj !== "object" || obj === null) {
      if (typeof obj === "string") {
        const regex = new RegExp("\\b" + targetValue + "\\b", "g");
        return obj.replace(regex, replacementValue) as unknown as T;
      }
      return obj === targetValue ? (replacementValue as unknown as T) : obj;
    }
    if (visited.has(obj)) {
      return visited.get(obj) as T;
    }

    const result = (Array.isArray(obj) ? [] : {}) as Record<string, unknown>;
    visited.set(obj, result);

    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      const newKey = key === targetValue ? replacementValue : key;
      if (typeof value === "string") {
        const regex = new RegExp("\\b" + targetValue + "\\b", "g");
        result[newKey] = value.replace(regex, replacementValue);
      } else {
        result[newKey] = Utils.replaceExactInObj(
          value,
          targetValue,
          replacementValue,
          visited,
        );
      }
    }

    return result as unknown as T;
  }

  static generateUUID(): string {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(
      /[xy]/g,
      function (c) {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      },
    );
  }
  static markdownToHtml(markdown: string): string {
    // Convert headers
    markdown = markdown.replace(/^#{1,6}\s+(.*)$/gm, (match, p1) => {
      const level = match.indexOf(" ");
      return `<h${level}>${p1}</h${level}>`;
    });

    // Convert bold (strong emphasis)
    markdown = markdown.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");

    // Convert italics (emphasis)
    markdown = markdown.replace(/\*(.*?)\*/g, "<em>$1</em>");

    // Convert links
    markdown = markdown.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2">$1</a>');

    // Convert unordered lists
    markdown = markdown.replace(
      /(\n|^)([-*])\s+(.*)/g,
      (_match, newline, _p1, p2) => {
        const listItem = `<li>${p2}</li>`;
        // Start a new list or continue a list
        return `${newline || ""}<ul>${listItem}</ul>`;
      },
    );

    // Ensure all lists are properly closed
    markdown = markdown.replace(/<\/ul>\n<ul>/g, "");

    // Wrap text in paragraph tags if it's not already wrapped
    markdown = markdown
      .split("\n")
      .map((line) => {
        if (!line.startsWith("<") && line.trim() !== "") {
          return `<p>${line.trim()}</p>`;
        }
        return line;
      })
      .join("\n");

    return markdown;
  }

  static getAxisWidthBasedOnSample(
    sample: number | undefined,
    formatter: ((value: number) => string) | "si" | undefined,
    fontSize: number,
  ): number {
    if (sample == undefined) {
      return 0;
    }
    let str: string;
    if (formatter) {
      if (formatter === "si") {
        str = d3.format(".3s")(sample);
      } else {
        str = formatter(sample);
      }
    } else {
      str = "" + sample;
    }
    if (str.includes(".")) {
      str = str.replace(/0+$/, "");
    }
    return Math.round(Utils.getTextWidth(str + "0", `${fontSize}px sans-serif`));
  }

  static getPrecisionBasedOnSample(
    sample: number | undefined,
    formatter: ((value: number) => string) | "si" | undefined,
  ): number {
    if (sample == undefined) {
      return 0;
    }
    let str: string;
    if (formatter) {
      if (formatter === "si") {
        str = d3.format(".3s")(sample);
      } else {
        str = formatter(sample);
      }
    } else {
      str = sample.toString();
    }
    if (str.includes(".")) {
      str = str.replace(/\.?0+$/, "");
    }
    const decimalIndex = str.indexOf(".");
    if (decimalIndex === -1) {
      return 0; // No decimal places
    } else {
      return str.length - decimalIndex - 1;
    }
  }

  static removeDuplicates<T>(array: T[]): T[] {
    const seen = new Set<string>();

    return array.filter((item) => {
      const serialized = JSON.stringify(item);

      if (seen.has(serialized)) {
        return false; // This item is a duplicate
      }

      seen.add(serialized);
      return true; // This item is unique so far
    });
  }

  static downloadCSV(arrOfObjects: Record<string, unknown>[]): void {
    function replacer(_key: string, value: unknown): unknown {
      return value === null ? "" : value;
    }

    if (!arrOfObjects || !arrOfObjects.length) {
      throw new Error("Array of objects is required");
    }

    // Create a mapping of original to sanitized header names
    const originalHeaders = Object.keys(arrOfObjects[0]);
    const sanitizedHeaders = originalHeaders.map((header) =>
      header.replace(/,/g, ""),
    );

    const csvRows = arrOfObjects.map((obj) =>
      sanitizedHeaders
        .map((_sanitizedHeader, index) =>
          JSON.stringify(obj[originalHeaders[index]], replacer),
        )
        .join(","),
    );

    const csvString = [sanitizedHeaders.join(","), ...csvRows].join("\n");

    const blob = new Blob([csvString], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);

    link.setAttribute("href", url);
    link.setAttribute("download", "data.csv");
    link.style.visibility = "hidden";

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
}
