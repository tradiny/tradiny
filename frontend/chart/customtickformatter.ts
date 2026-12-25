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

import type { ChartScale, TickFormatter } from "../types/chart";
import type { DataPoint } from "../types/backend";

/**
 * The axis the formatter reads its tick positions from. The chart hands it a
 * d3fc axis; only the scale is needed, so the narrow shape is declared here
 * rather than importing the axis type (which would close an import cycle).
 */
interface AxisLike {
  scale(): ChartScale;
}

/**
 * The data the formatter maps tick indices back to dates through.
 *
 * Structurally compatible with the DataProvider, so the chart can pass it
 * directly without a cast.
 */
interface DataProviderLike {
  data: DataPoint[] | null;
}

type GetTextWidthFn = (text: string) => number;

/**
 * One tick the formatter has been asked about, wrapped so the strategies can
 * read both representations of the same moment: the numeric position in the
 * data array (`dLinear`, used for pixel-width measurements) and the parsed
 * Date (`dDate`, used for the UTC accessors that build the label).
 */
interface WrappedTick {
  dLinear: number;
  dDate: Date;
}

/**
 * The six label components a date formats to, plus the two operations the tick
 * strategies need on top of them: joining the components into a label (in the
 * configured date order) and measuring how wide the label is.
 *
 * The strategies blank components out when they would be redundant, so the
 * join and the measurement are closures over the mutable components rather
 * than methods on a fixed shape.
 */
interface DateLabel {
  time: string;
  day: string;
  date: string;
  orIn: string;
  month: string;
  year: string;
  toString(): string;
  width(): number;
}

/**
 * One of the four tick-label strategies. Each takes the wrapped tick plus the
 * tick's index and position within the axis, and returns the label to render.
 *
 * This is narrower than d3's tick-format signature on purpose: the strategies
 * never look at d3's tick array, only at the wrapped tick `datumFormat` hands
 * them, so they do not have to accept d3's TypedArray.
 */
type TickStrategy = (
  tick: WrappedTick,
  index: number,
  ticks: WrappedTick[],
) => string;

/**
 * Formats tick labels for a time axis, collapsing redundant components
 * (repeated year, month, day, time) when consecutive ticks share them, and
 * dropping components entirely when the pixel width would overflow.
 *
 * Three strategies are selected by the chart interval:
 * - strategyMinute: 1m..12h
 * - strategyDaily: 1d, 3d, 1w
 * - strategyAnnual: 1M
 */
export class CustomTickDateFormatter {
  private axis: AxisLike;
  private ticksArray: number[] = [];
  private scale: ChartScale;
  private offset: number;
  private dataProvider: DataProviderLike | null;
  private dateFormat: string;
  private getTextWidth: GetTextWidthFn;
  private strategy: TickStrategy;
  private months: string[];
  private weekDays: string[];
  private preD: Date | null = null;
  private preDLinear: number | null = null;
  private ticksArrayDate: Date[] = [];
  private textArrayWidths: (labels: string[]) => number[];
  private textWidth: {
    time: number;
    weekDays: number[];
    date: number[];
    orIn: number;
    months: number[];
    year: number[];
  };
  private resultPrototype: (d: Date) => DateLabel;
  private predecessorDate: (d: Date) => Date;
  private tickPixelWidth: (dLinear: number) => number;
  private paddNumber: (d: number) => string;
  private makeUTC: (d: Date) => Date;
  private makeOffsetDate: (date: Date, offset: number) => Date;
  private dateFormatY: (d: Date) => string;
  private dateFormatM: (d: Date) => string;
  private dateFormatT: (d: Date) => string;
  private ordinalIndicator: (n: number) => string;
  private strategy00: TickStrategy;
  private strategyMinute: TickStrategy;
  private strategyDaily: TickStrategy;
  private strategyAnnual: TickStrategy;
  public datumFormat!: TickFormatter;

  constructor(
    axis: AxisLike,
    offset = 0,
    dataProvider: DataProviderLike | null = null,
    strategy: string = "1h",
    months: string[] = [
      "Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ],
    weekDays: string[] = ["Sun", "Mon", "Tue", "Wen", "Thu", "Fri", "Sat"],
    dateFormat?: string,
    getTextWidth?: GetTextWidthFn,
  ) {
    this.axis = axis;
    this.ticksArray = axis.scale().ticks?.() ?? [];
    this.scale = axis.scale();
    this.offset = offset;
    this.dataProvider = dataProvider;
    this.dateFormat =
      dateFormat != null && dateFormat !== ""
        ? dateFormat
        : this.offset >= -10 && this.offset <= -5
          ? "US"
          : "EU";
    this.getTextWidth = (getTextWidth ?? ((t: string) => t.length * 8)).bind(this);
    this.strategy = () => "NaN";
    this.months = months;
    this.weekDays = weekDays;

    this.textArrayWidths = (labels: string[]) => {
      const result: number[] = [];
      for (let i = 0; i < labels.length; i++) {
        result.push(this.getTextWidth(String(" " + labels[i])));
      }
      return result;
    };

    this.textWidth = {
      time: this.getTextWidth(" 00:00"),
      weekDays: this.textArrayWidths(this.weekDays),
      date: [this.getTextWidth(" 0"), this.getTextWidth(" 00")],
      orIn: this.getTextWidth("nd"),
      months: this.textArrayWidths(this.months),
      year: [this.getTextWidth(" 0000"), this.getTextWidth(" '00")],
    };

    // Builds the six label components for a date, plus the two operations the
    // strategies need on top of them: joining the components into a label (in
    // the configured date order) and measuring how wide the label is.
    this.resultPrototype = (d: Date): DateLabel => {
      const result = {
        time: String(" " + this.dateFormatT(d)),
        day: String(" " + this.weekDays[d.getUTCDay()]),
        date: String(" " + d.getUTCDate()),
        orIn: this.ordinalIndicator(d.getUTCDate()),
        month: String(" " + this.dateFormatM(d)),
        year: String(" " + this.dateFormatY(d)),
      };

      const joined: DateLabel = Object.assign(result, {
        toString:
          this.dateFormat === "US"
            ? () => result.time + result.day + result.month + result.date + result.orIn + result.year
            : () => result.time + result.day + result.date + result.orIn + result.month + result.year,
        width: () => {
          let width = 0;
          if (result.time !== "") {
            width += this.textWidth.time;
          }
          if (result.day !== "") {
            width += this.textWidth.weekDays[d.getUTCDay()] ?? 0;
          }
          if (result.date !== "") {
            width += this.textWidth.date[d.getUTCDate() < 10 ? 0 : 1] ?? 0;
          }
          if (result.orIn !== "") {
            width += this.textWidth.orIn;
          }
          if (result.month !== "") {
            width += this.textWidth.months[d.getUTCMonth()] ?? 0;
          }
          if (result.year !== "") {
            width += this.textWidth.year[result.year.length === 5 ? 0 : 1] ?? 0;
          }
          return width;
        },
      });

      return joined;
    };

    this.predecessorDate = (d: Date) => (this.preD === null ? d : this.preD);

    this.tickPixelWidth = (dLinear: number) =>
      this.preDLinear === null
        ? Number.POSITIVE_INFINITY
        : this.scale(dLinear) - this.scale(this.preDLinear);

    this.paddNumber = (d: number) => (d < 10 ? String("0" + d) : String(d));

    this.makeUTC = (d: Date) => {
      const result = new Date(d);
      result.setUTCDate(d.getDate());
      result.setUTCHours(d.getHours(), d.getMinutes());
      return result;
    };

    this.makeOffsetDate = (date: Date, offset: number) => {
      if (!date) {
        return date;
      }
      const _offset = {
        value: offset,
        isPositive: offset >= 0,
        hours: Math.trunc(Math.abs(offset)),
        minutes: Math.trunc(
          (Math.abs(offset) - Math.trunc(Math.abs(offset))) * 60,
        ),
      };
      const result = this.makeUTC(date);
      let carryOver = 0;
      let newMinutes = 0;
      let newHours = 0;
      let newDate = 0;
      if (_offset.isPositive) {
        newMinutes = result.getUTCMinutes() + _offset.minutes;
        if (newMinutes > 59) {
          carryOver = Math.trunc(newMinutes / 60);
          newMinutes = newMinutes % 60;
        }
        newHours = result.getUTCHours() + _offset.hours + carryOver;
        if (newHours > 23) {
          carryOver = Math.trunc(newHours / 24);
          newHours = newHours % 24;
        } else {
          carryOver = 0;
        }
        newDate = result.getUTCDate() + carryOver;
      } else {
        newMinutes = result.getUTCMinutes() - _offset.minutes;
        if (newMinutes < 0) {
          carryOver = 1 + Math.abs(Math.trunc(newMinutes / 60));
          newMinutes = newMinutes + carryOver * 60;
        }
        newHours = result.getUTCHours() - _offset.hours - carryOver;
        if (newHours < 0) {
          carryOver = 1 + Math.abs(Math.trunc(newHours / 24));
          newHours = newHours + carryOver * 24;
        } else {
          carryOver = 0;
        }
        newDate = result.getUTCDate() - carryOver;
      }

      result.setUTCDate(newDate);
      result.setUTCHours(newHours, newMinutes);
      return result;
    };

    this.dateFormatY = (d: Date) => String(d.getUTCFullYear());
    this.dateFormatM = (d: Date) => String(this.months[d.getUTCMonth()]);
    this.dateFormatT = (d: Date) =>
      String(
        this.paddNumber(d.getUTCHours()) +
          ":" +
          this.paddNumber(d.getUTCMinutes()),
      );
    this.ordinalIndicator = (n: number) =>
      String(
        n >= 4 ? "th" : n === 3 ? "rd" : n === 2 ? "nd" : n === 1 ? "st" : "",
      );

    const isSameTimeArr = (dateArray: Date[], thisDate: Date, i: number): boolean => {
      if (dateArray.length > 1 && i < dateArray.length) {
        if (thisDate.getUTCHours() === dateArray[i]!.getUTCHours()) {
          if (i + 1 < dateArray.length) {
            return isSameTimeArr(dateArray, dateArray[i]!, i + 1);
          } else {
            return true;
          }
        } else {
          return false;
        }
      } else {
        return false;
      }
    };

    const isSameMonthArr = (dateArray: Date[], thisDate: Date, i: number): boolean => {
      if (dateArray.length > 1 && i < dateArray.length) {
        if (thisDate.getUTCMonth() === dateArray[i]!.getUTCMonth()) {
          if (i + 1 < dateArray.length) {
            return isSameMonthArr(dateArray, dateArray[i]!, i + 1);
          } else {
            return true;
          }
        } else {
          return false;
        }
      } else {
        return false;
      }
    };

    this.strategy00 = (_tick: WrappedTick) => {
      const d = _tick.dDate;
      const result = this.resultPrototype(d);
      return result.toString();
    };

    this.strategyMinute = (_tick: WrappedTick, i: number, a: WrappedTick[]) => {
      const dLinear = _tick.dLinear;
      const d = _tick.dDate;
      const result = this.resultPrototype(d);

      if (i !== 0) {
        const preD = this.predecessorDate(d);
        const isSameTime =
          preD.getUTCHours() === d.getUTCHours() &&
          preD.getUTCMinutes() === d.getUTCMinutes();
        const isSameMonth = preD.getUTCMonth() === d.getUTCMonth();
        const isSameDate = preD.getUTCDate() === d.getUTCDate();
        const isSameYear = preD.getUTCFullYear() === d.getUTCFullYear();
        const tickWidth = this.tickPixelWidth(dLinear);
        const doesFit = () => result.width() < tickWidth;

        if (isSameYear) result.year = "";
        if (isSameTime) result.time = "";
        if (isSameDate && isSameMonth && isSameYear) {
          result.day = "";
          result.date = "";
          result.orIn = "";
          result.month = "";
          result.year = "";
        }
        if (!doesFit()) result.day = "";
        if (!doesFit()) result.orIn = "";
        if (!doesFit()) result.time = "";
      } else {
        const approximateTickWidth =
          this.scale(this.ticksArray[this.ticksArray.length - 1]) / a.length;
        const doesFit = () =>
          result.width() < approximateTickWidth || a.length === 1;

        if (!doesFit()) {
          result.day = "";
          result.orIn = "";
        }
        if (!doesFit() && result.year !== "") {
          result.year = String(" '" + result.year.slice(-2));
        }
        if (!doesFit()) result.year = "";
        if (!doesFit()) result.time = "";
      }
      return result.toString();
    };

    this.strategyDaily = (_tick: WrappedTick, i: number, a: WrappedTick[]) => {
      const dLinear = _tick.dLinear;
      const d = _tick.dDate;
      const result = this.resultPrototype(d);
      if (i !== 0) {
        const preD = this.predecessorDate(d);
        const isSameTime =
          preD.getUTCHours() === d.getUTCHours() &&
          preD.getUTCMinutes() === d.getUTCMinutes();
        const isSameMonth = preD.getUTCMonth() === d.getUTCMonth();
        const isSameDate = preD.getUTCDate() === d.getUTCDate();
        const isSameYear = preD.getUTCFullYear() === d.getUTCFullYear();
        const tickWidth = this.tickPixelWidth(dLinear);
        const doesFit = () => result.width() < tickWidth;

        if (isSameYear) result.year = "";
        result.time = "";
        if (isSameTime) result.time = "";
        if (!isSameTime && isSameDate && isSameMonth && isSameYear) {
          result.day = "";
          result.date = "";
          result.orIn = "";
          result.month = "";
          result.year = "";
        }
        if (!doesFit()) result.day = "";
        if (!doesFit()) result.orIn = "";
        if (!doesFit() && !isSameMonth) result.date = "";
        if (!doesFit() && isSameMonth) result.month = "";
        if (!doesFit() && !isSameYear) result.month = "";
        if (!doesFit() && result.year !== "") {
          result.year = String(" '" + result.year.slice(-2));
        }
      } else {
        const approximateTickWidth =
          this.scale(this.ticksArray[this.ticksArray.length - 1]) / a.length;
        const doesFit = () =>
          result.width() < approximateTickWidth || a.length === 1;
        const isSameTime = isSameTimeArr(this.ticksArrayDate, this.ticksArrayDate[0]!, 1);
        const isSameMonth = isSameMonthArr(this.ticksArrayDate, this.ticksArrayDate[0]!, 1);
        result.time = "";
        if (!doesFit()) {
          result.day = "";
          result.orIn = "";
        }
        if (!doesFit() && isSameTime) result.time = "";
        if (!doesFit() && !isSameMonth) result.time = "";
        if (!doesFit() && !isSameMonth) result.date = "";
        if (!doesFit() && result.year !== "") {
          result.year = String(" '" + result.year.slice(-2));
        }
      }
      return result.toString();
    };

    this.strategyAnnual = (_tick: WrappedTick, i: number, a: WrappedTick[]) => {
      const dLinear = _tick.dLinear;
      const d = _tick.dDate;
      const result = this.resultPrototype(d);

      if (i !== 0) {
        const preD = this.predecessorDate(d);
        const isSameTime =
          preD.getUTCHours() === d.getUTCHours() &&
          preD.getUTCMinutes() === d.getUTCMinutes();
        const isSameMonth = preD.getUTCMonth() === d.getUTCMonth();
        const isSameDate = preD.getUTCDate() === d.getUTCDate();
        const isSameYear = preD.getUTCFullYear() === d.getUTCFullYear();
        const tickWidth = this.tickPixelWidth(dLinear);
        const doesFit = () => result.width() < tickWidth;

        if (isSameYear) result.year = "";
        if (isSameTime) result.time = "";
        if (!isSameTime && isSameDate && isSameMonth && isSameYear) {
          result.day = "";
          result.date = "";
          result.orIn = "";
          result.month = "";
          result.year = "";
        }
        if (!doesFit()) result.time = "";
        if (!doesFit()) result.day = "";
        if (!doesFit()) result.orIn = "";
        if (!doesFit() && !isSameMonth && !isSameYear) result.date = "";
        if (!doesFit() && !isSameYear) {
          result.date = "";
          result.month = "";
        }
        if (!doesFit() && !isSameMonth && isSameDate) result.date = "";
        if (!doesFit() && result.year !== "") {
          result.year = String(" '" + result.year.slice(-2));
        }
      } else {
        const approximateTickWidth =
          this.scale(this.ticksArray[this.ticksArray.length - 1]) / a.length;
        const doesFit = () =>
          result.width() < approximateTickWidth || a.length === 1;
        const isSameMonth = isSameMonthArr(this.ticksArrayDate, this.ticksArrayDate[0]!, 1);
        if (!doesFit()) {
          result.day = "";
          result.orIn = "";
        }
        if (!doesFit()) result.time = "";
        if (!doesFit() && !isSameMonth) result.date = "";
        if (!doesFit() && result.year !== "") {
          result.year = String(" '" + result.year.slice(-2));
        }
      }
      return result.toString();
    };

    switch (strategy) {
      case "1m":
      case "5m":
      case "15m":
      case "30m":
      case "1h":
      case "2h":
      case "3h":
      case "4h":
      case "6h":
      case "8h":
      case "12h":
        this.strategy = this.strategyMinute;
        break;
      case "1d":
      case "3d":
      case "1w":
        this.strategy = this.strategyDaily;
        break;
      case "1M":
        this.strategy = this.strategyAnnual;
        break;
      default:
        this.strategy = this.strategy00;
    }

    // The chart calls this with a plain array (see AxisHandler.addXLabel,
    // which passes []); d3 calls it with a TypedArray of domain values. The
    // strategies only read `.length`, so the parameter is widened to match.
    this.datumFormat = (domainValue: unknown, _i: number, a: unknown[]) => {
      // The formatter is called both by d3 (with the tick's domain value) and
      // directly by the chart with an already-rounded index; both are numbers.
      const dLinear = Number(domainValue);
      const row = this.dataProvider?.data?.[dLinear];
      const dDate = row?._dateObj;
      if (!dDate) {
        return "";
      }
      const wrapped: WrappedTick = {
        dLinear,
        dDate: this.makeOffsetDate(dDate, this.offset),
      };

      this.ticksArray = this.axis.scale().ticks?.() ?? [];
      this.ticksArrayDate = this.ticksArray.map((tick: number) =>
        this.dataProvider?.data?.[tick]?._dateObj ?? new Date(),
      );

      const result = this.strategy(wrapped, _i, a as WrappedTick[]);

      this.preD = wrapped.dDate;
      this.preDLinear = wrapped.dLinear;

      return result;
    };
  }
}
