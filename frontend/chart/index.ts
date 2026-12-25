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
import { Renderer } from "../renderer.js";

import { Utils } from "./utils.js";
import { GridHandler } from "./grid.js";
import { DataProvider } from "./dataprovider.js";
import { AxisHandler } from "./axis.js";
import { CacheHandler } from "./cache.js";
import { DataHandler } from "./data.js";
import { DOMHandler } from "./dom.js";
import { InteractionHandler } from "./interaction.js";
import { OperationsHandler } from "./operations.js";
import { DrawingHandler } from "./drawing.js";
import { RenderHandler } from "./render.js";
import { SaveHandler } from "./save.js";
import { ImageHandler } from "./image.js";
import type { FcChart, FcComponent, FcCrosshair, FcGridline, FcMultiSeries, FcPointer, FcZoom } from "../vendor/d3fc/types";
import type { AxisLabel, ChartAxis, ChartContext, ChartScale, DataRange, PaneRecord } from "../types/chart";
import type { ChartOptions, DataEntity } from "../types/backend";
import type { IndicatorDefinition, IndicatorRenderSettings } from "../types/config";
import type { CustomTickDateFormatter } from "./customtickformatter.js";
import type { DequeOfSegmentTrees } from "./tree4";
import type { DrawingChart, DrawingPaneData } from "./drawing.js";

export default class TradinyChart implements ChartContext {
  static DataProvider = DataProvider;
  static Utils = Utils;
  static ThemeKey = "TradinyTheme";
  afterCreatedEvents: Array<() => void> = [];
  alreadyCreated = false;
  saveHandler: SaveHandler;
  renderer!: Renderer;
  id!: string;
  options!: ChartOptions;
  type!: "svg" | "webgl";
  elementId!: string;
  panes!: PaneRecord[];
  private _onRendered: Array<() => void> = [];
  private _rendered = false;
  gridHandler!: GridHandler;
  dataProvider!: DataProvider;
  dataHandler!: DataHandler;
  cacheHandler!: CacheHandler;
  DOMHandler!: DOMHandler;
  axisHandler!: AxisHandler;
  renderHandler!: RenderHandler;
  interactionHandler!: InteractionHandler;
  operationsHandler!: OperationsHandler;
  drawingHandler!: DrawingHandler;
  imageHandler!: ImageHandler;
  R!: RenderHandler["R"];

  // Chart-level state the handlers attach at runtime (see initializeProperties
  // for the subset initialised from the options object). Declared here so
  // handler code that reaches through `chart.<field>` is type-checked.
  legendExpandedDefault?: boolean;
  metadata?: Record<string, unknown>;
  initialZoom?: { start: string; end: string };
  paddingPixels?: number;
  dynamicYAxis?: boolean;
  visiblePoints?: number;
  enableGridLines!: boolean;
  pointSpacingFactor?: number;
  size?: string;
  widthControls!: number;
  xAxisHeight!: number;
  fontSize!: number;
  textHeight?: number;
  features!: string[];
  defaultBullishCandleColor?: string;
  defaultBearishCandleColor?: string;
  resizing?: boolean;
  yAxisPadding?: number;
  history?: Array<{ remove: () => void }>;
  gridPosition?: string;

  // DOM / d3 structures, populated by DOMHandler and AxisHandler.
  d3ContainerEl!: d3.Selection<HTMLElement, unknown, null, undefined>;
  domContainerEl!: HTMLElement;
  controlsOuterEl!: d3.Selection<HTMLElement, unknown, null, undefined>;
  controlsEl!: d3.Selection<HTMLElement, unknown, null, undefined>;
  settingsEl!: d3.Selection<HTMLElement, unknown, null, undefined>;
  d3ChartEls!: Array<d3.Selection<HTMLElement, unknown, null, undefined>>;
  domChartEls!: Array<unknown>;
  fcCharts!: Array<FcChart>;
  d3ChartSvgEls!: Array<d3.Selection<SVGElement, unknown, null, undefined>>;
  xAxisEl!: d3.Selection<HTMLElement, unknown, null, undefined>;
  xAxisSvg!: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  xAxisGridPosition!: [number, number];
  xAxisLabel?: AxisLabel;
  delimiterEls!: Array<d3.Selection<HTMLElement, unknown, null, undefined>>;
  yAxes!: Array<Record<string, ChartAxis>>;
  yAxesSvg!: Array<Record<string, d3.Selection<SVGElement, unknown, null, undefined>>>;
  yAxesWidths!: number[][];
  yAxesDivision!: Record<string, number>;
  yAxesPrecision!: Record<string, number>;
  firstAxisKey!: string[];
  xScale!: ChartScale;
  paneHeights!: number[];
  paneWidth!: number;
  zoom!: FcZoom;
  _domain?: DataRange;
  initialPosition?: { x: number; y: number };
  mousePosition?: { i: number; position: { x: number; y: number } };
  customTickDateFormater!: CustomTickDateFormatter;
  webglMultiSeries!: Array<FcMultiSeries>;
  svgMultiSeries!: Array<FcMultiSeries>;
  gridlines!: Array<FcGridline>;
  crosshairs!: Array<FcCrosshair>;
  pointers!: Array<FcPointer>;
  series!: FcComponent[];
  dataCache!: Array<Map<string, DequeOfSegmentTrees>>;
  loadingKeys!: Array<Array<string>>;
  drawingData!: Array<DrawingPaneData>;
  drawingCanvases!: Array<d3.Selection<SVGElement, unknown, null, undefined>>;
  drawingDrags!: Array<unknown>;

  static initialize(options: ChartOptions) {
    const gridHandler = new GridHandler(options);
    gridHandler.createGrid();
    gridHandler.initializeCharts();
    return gridHandler;
  }

  constructor() {
    this.saveHandler = new SaveHandler(this);

    this._onRendered = [];
    this._rendered = false;
  }

  async initialize(options: ChartOptions, afterCreated?: () => void): Promise<void> {
    this.gridHandler = (options.gridHandler as GridHandler) || new GridHandler(options);
    this.dataProvider = new DataProvider(this, options.dataProvider ?? {});
    this.dataHandler = new DataHandler(this); // please, do not store any state in handlers
    this.cacheHandler = new CacheHandler(this);
    this.DOMHandler = new DOMHandler(this);
    this.axisHandler = new AxisHandler(this);
    this.renderHandler = new RenderHandler(this);
    this.interactionHandler = new InteractionHandler(this);
    this.operationsHandler = new OperationsHandler(this);
    this.drawingHandler = new DrawingHandler(this as unknown as DrawingChart);
    this.imageHandler = new ImageHandler(this);

    if (afterCreated) {
      this.afterCreatedEvents.push(afterCreated);
    }

    this.R = this.renderHandler.R; // shortcut

    this.initializeProperties(options);

    const theme = localStorage.getItem(TradinyChart.ThemeKey);
    this.DOMHandler.controls.setTheme(
      this.gridHandler.options.theme || options.theme || theme || "dark",
    );

    this.dataProvider.onReady(async () => {
      this.cacheHandler.buildCaches();
      this.DOMHandler.initializeDOMElements();

      this.axisHandler.configureXAxis(options);

      for (let i = 0; i < this.panes.length; i++) {
        this.axisHandler.configureYAxes(i);
        this.dataHandler.configureSeries(i);
        this.DOMHandler.createChart(i);
      }

      for (let i = 0; i < this.afterCreatedEvents.length; i++) {
        this.afterCreatedEvents[i]();
      }
      this.alreadyCreated = true;

      this.DOMHandler.gridUpdated();

      this.renderHandler.render();
      this.interactionHandler.setupAllInteractions();

      this.dataProvider.onUpdated(
        this.dataHandler.onData.bind(this.dataHandler),
      );
    });

    await this.parseArgs();

    // attach events to add indicators, initial loading
    if (this.dataProvider.config?.data) {
      for (let i = 0; i < this.dataProvider.config.data.length; i++) {
        const data = this.dataProvider.config.data[i];
        if (data.type === "indicator") {
          let onIndicatorData;
          if (!options.indicatorMetadataAlreadyAdded) {
            onIndicatorData = (render: IndicatorRenderSettings) => () =>
              this.operationsHandler.onIndicatorData(render, undefined);
          } else {
            onIndicatorData = () => () => {
              this.renderHandler.render();
            };
          }
          this.dataProvider._onIndicatorData[data.id!] = onIndicatorData(
            data.render as unknown as IndicatorRenderSettings,
          );
        }
      }
    }

    requestAnimationFrame(() => {
      console.log("rendered");
      this.rendered();
    });
  }
  extractIndicators(
    searchParams: URLSearchParams,
  ): Array<{ name: string; params: Record<string, string> }> {
    const indicators: Array<{ name: string; params: Record<string, string> }> = [];
    let index = 1;
    let indicator: string | null;

    while ((indicator = searchParams.get(`indicator${index}`))) {
      const params: Record<string, string> = {};
      const indicatorPrefix = `indicator${index}-`; // Prefix for the current indicator

      searchParams.forEach((value, key) => {
        // Match params for the current indicator with the specific index
        if (key.startsWith(indicatorPrefix)) {
          const paramName = key.substring(indicatorPrefix.length); // Extract the parameter name after the prefix
          params[paramName] = value;
        }
      });

      indicators.push({
        name: indicator,
        params: params,
      });

      index++;
    }

    return indicators;
  }

  async searchData(symbol: string): Promise<DataEntity> {
    return new Promise<DataEntity>((resolve) => {
      this.dataProvider.searchData(symbol, (data) => {
        for (let i = 0; i < data.length; i++) {
          if (data[i].name === symbol) {
            resolve(data[i]);
          }
        }
      });
    });
  }
  async searchIndicators(name: string): Promise<IndicatorDefinition | undefined> {
    return new Promise<IndicatorDefinition | undefined>((resolve) => {
      this.dataProvider.searchIndicators(name, (data) => {
        resolve(data[0]);
      });
    });
  }
  addData(data: DataEntity): Promise<void> {
    return new Promise<void>((resolve) => {
      this.DOMHandler.controls.defaultAddData(data, () => {
        resolve();
      });
    });
  }
  addIndicator(indicator: IndicatorDefinition, indicator_params: Record<string, string>): Promise<void> {
    return new Promise<void>((resolve) => {
      this.DOMHandler.controls.defaultAddIndicator(
        indicator,
        indicator_params,
        () => {
          resolve();
        },
      );
    });
  }
  onConnect(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.dataProvider.onConnect(resolve);
    });
  }

  async parseArgs(): Promise<void> {
    if (
      !this.options.dataProvider?.data ||
      this.options.dataProvider.data.length === 0
    ) {
      const currentUrl = window.location.href;
      const urlObj = new URL(currentUrl);
      const searchParams = new URLSearchParams(urlObj.search);
      const symbol = searchParams.get("s");
      const interval = searchParams.get("i");
      const count = searchParams.get("c");
      const theme = searchParams.get("t");
      if (theme) {
        this.DOMHandler.controls.setTheme(theme);
      }
      const indicators = this.extractIndicators(searchParams);

      if (symbol && interval) {
        // Deep-link load (?s=&i=&...): render the legend uncollapsed by default
        // (honoured by the DOM legend builder) instead of leaving it collapsed.
        this.legendExpandedDefault = true;
        this.dataProvider.interval = interval;
        await this.onConnect();

        const data = await this.searchData(symbol);
        if (count) {
          data.count = parseInt(count, 10);
        }
        await this.addData(data);

        for (let i = 0; i < indicators.length; i++) {
          const indicator_name = indicators[i].name;
          const indicator_params = indicators[i].params;
          const indicator = await this.searchIndicators(indicator_name);
          if (indicator) {
            await this.addIndicator(indicator, indicator_params);
          } else {
            console.log(`Error: indicator not found ${indicator_name}`);
          }
        }
      } else {
        const tabs = ["charts", "data"];
        if (this.options.gridPosition === "1x1") {
          tabs.unshift("grids");
        }
        this.DOMHandler.controls.addWindow(tabs, true);
      }
    }
  }

  initializeProperties(options: ChartOptions): void {
    if (options.id) {
      this.id = options.id;
    } else {
      let count = 1;
      while (
        (window as unknown as Record<string, unknown>)[
          `Tradiny${count}`
        ] !== undefined
      ) {
        count++;
      }
      this.id = `Tradiny${count}`;
    }
    (window as unknown as Record<string, unknown>)[this.id] = this; // save reference to window object to be able to access it from templates

    this.options = options;

    this.type =
      options.type === "svg" || options.type === "webgl"
        ? options.type
        : this.isMobile()
          ? "svg"
          : "webgl";
    this.metadata = options.metadata;
    this.elementId = options.elementId!;
    this.panes = options.panes ?? [];
    this.initialZoom = options.initialZoom;
    this.paddingPixels = options.paddingPixels || 10;
    this.dynamicYAxis = options.dynamicYAxis || true;
    this.visiblePoints = options.visiblePoints || 300;
    this.enableGridLines = options.gridLines === false ? false : true;
    this.pointSpacingFactor = options.pointSpacingFactor || 0.2;
    let calculatedSize = "large";
    if (window.innerWidth < 844) {
      calculatedSize = "small";
    }
    this.size =
      this.gridHandler.options.size || this.options.size || calculatedSize;
    if (this.options.size === "small") {
      this.widthControls = 34;
      this.xAxisHeight = 35;
      this.fontSize = 14;
    } else {
      this.widthControls = 27;
      this.xAxisHeight = 25;
      this.fontSize = 12;
    }
    this.features = options.features || [
      "grid",
      "interval",
      "add",
      "alert",
      "drawing",
      "back",
      "text",
      "line",
      "horizontal-line",
      "vertical-line",
      "brush",
      "ruler",
      "fib",
      "save",
      "load",
      "prompt",
    ];
    if (this.features.length === 0) {
      this.widthControls = 0;
    }
    this.defaultBullishCandleColor = "#8be04e";
    this.defaultBearishCandleColor = "#ea5545";
    this.textHeight = Utils.getTextHeight("0", `${this.fontSize}px sans-serif`);
    this.resizing = false;
    this.renderer = new Renderer(this);
    this.yAxisPadding = 10;

    this.history = [];

    // per chart:
    this.d3ChartEls = [];
    this.domChartEls = [];

    this.fcCharts = []; // fc.chartCartesian
    this.d3ChartSvgEls = [];

    this.firstAxisKey = [];
    this.yAxes = [];
    this.yAxesSvg = [];

    this.webglMultiSeries = [];
    this.svgMultiSeries = [];

    this.gridlines = []; // fc.annotationSvgGridline
    this.crosshairs = []; //fc.annotationSvgCrosshair()
    this.pointers = []; // fc.pointer
    this.mousePosition = undefined; // {i, position}
    this.delimiterEls = [];

    this.drawingData = [];
    this.drawingCanvases = [];
    this.drawingDrags = [];

    this.loadingKeys = [];
  }

  afterCreated(cb: () => void): void {
    if (this.alreadyCreated) {
      cb();
    } else {
      this.afterCreatedEvents.push(cb);
    }
  }

  back(): void {
    if (this.history?.length) {
      const h = this.history.pop();
      h?.remove();
    }
  }

  select(selector: string): d3.Selection<HTMLElement, unknown, null, undefined> {
    const sel: d3.Selection<HTMLElement, unknown, HTMLElement, unknown> = d3.select(
      `#${this.elementId}`,
    );
    return sel.select(selector) as unknown as d3.Selection<
      HTMLElement,
      unknown,
      null,
      undefined
    >;
  }

  async downloadImage() {
    return await this.imageHandler.downloadImage(this.elementId, "data", {
      scale: 3,
      format: "png",
      quality: 1,
    });
  }

  async toImage() {
    return await this.imageHandler.getImage(this.elementId, {
      scale: 3,
      format: "png",
      quality: 1,
    });
  }

  async describe(): Promise<string> {
    function numberToOrdinal(n: number): string {
      if (typeof n !== "number" || isNaN(n)) return `${n}`;

      const suffixes = ["th", "st", "nd", "rd"];
      const remainder = n % 100;

      return (
        n +
        (suffixes[(remainder - 20) % 10] || suffixes[remainder] || suffixes[0])
      );
    }

    let desc = `The chart is on a ${this.dataProvider.interval} interval.\n`;

    for (let i = 0; i < this.panes.length; i++) {
      if (i === 0 && this.panes.length > 1) {
        desc = `The chart has ${this.panes.length} panes.\n\n`;
      }

      if (this.panes.length > 1) {
        desc += `${numberToOrdinal(i + 1)} pane contains: \n `;
      }

      const pane = this.panes[i];
      for (let j = 0; j < pane.metadata.length; j++) {
        const metadata = pane.metadata[j];
        if (!metadata.legend) {
          continue;
        }

        switch (metadata.type) {
          case "candlestick":
            for (let k = 0; k < metadata.legend.length; k++) {
              const l = metadata.legend[k];
              desc += `  - Candlestick chart ${this.DOMHandler.toLabelText(l.label)}.\n`;
            }
            break;
          case "line":
            for (let k = 0; k < metadata.legend.length; k++) {
              const l = metadata.legend[k];
              desc += `  - Line ${this.DOMHandler.toLabelText(l.label)}, color ${l.color}.\n`;
            }
            break;
          case "bar":
            for (let k = 0; k < metadata.legend.length; k++) {
              const l = metadata.legend[k];
              desc += `  - Line ${this.DOMHandler.toLabelText(l.label)}, color ${l.color}.\n`;
            }
            break;
        }
      }

      for (let j = 0; j < pane.yAxes.length; j++) {
        const ax = pane.yAxes[j];
        const axKey = ax.key.split("-").pop();
        desc += `  - The ${axKey} axis is on the ${ax.orient} side.\n`;
      }
      desc += `\n`;
    }

    return desc;
  }

  onRendered(cb: () => void): void {
    this._onRendered.push(cb);
    if (this._rendered) {
      cb();
    }
  }

  rendered(): void {
    this._rendered = true;
    for (let i = 0; i < this._onRendered.length; i++) {
      this._onRendered[i]();
    }
  }

  isMobile(): boolean {
    let check = false;
    (function (a: string) {
      if (
        /(android|bb\d+|meego).+mobile|avantgo|bada\/|blackberry|blazer|compal|elaine|fennec|hiptop|iemobile|ip(hone|od)|iris|kindle|lge |maemo|midp|mmp|mobile.+firefox|netfront|opera m(ob|in)i|palm( os)?|phone|p(ixi|re)\/|plucker|pocket|psp|series(4|6)0|symbian|treo|up\.(browser|link)|vodafone|wap|windows ce|xda|xiino/i.test(
          a,
        ) ||
        /1207|6310|6590|3gso|4thp|50[1-6]i|770s|802s|a wa|abac|ac(er|oo|s\-)|ai(ko|rn)|al(av|ca|co)|amoi|an(ex|ny|yw)|aptu|ar(ch|go)|as(te|us)|attw|au(di|\-m|r |s )|avan|be(ck|ll|nq)|bi(lb|rd)|bl(ac|az)|br(e|v)w|bumb|bw\-(n|u)|c55\/|capi|ccwa|cdm\-|cell|chtm|cldc|cmd\-|co(mp|nd)|craw|da(it|ll|ng)|dbte|dc\-s|devi|dica|dmob|do(c|p)o|ds(12|\-d)|el(49|ai)|em(l2|ul)|er(ic|k0)|esl8|ez([4-7]0|os|wa|ze)|fetc|fly(\-|_)|g1 u|g560|gene|gf\-5|g\-mo|go(\.w|od)|gr(ad|un)|haie|hcit|hd\-(m|p|t)|hei\-|hi(pt|ta)|hp( i|ip)|hs\-c|ht(c(\-| |_|a|g|p|s|t)|tp)|hu(aw|tc)|i\-(20|go|ma)|i230|iac( |\-|\/)|ibro|idea|ig01|ikom|im1k|inno|ipaq|iris|ja(t|v)a|jbro|jemu|jigs|kddi|keji|kgt( |\/)|klon|kpt |kwc\-|kyo(c|k)|le(no|xi)|lg( g|\/(k|l|u)|50|54|\-[a-w])|libw|lynx|m1\-w|m3ga|m50\/|ma(te|ui|xo)|mc(01|21|ca)|m\-cr|me(rc|ri)|mi(o8|oa|ts)|mmef|mo(01|02|bi|de|do|t(\-| |o|v)|zz)|mt(50|p1|v )|mwbp|mywa|n10[0-2]|n20[2-3]|n30(0|2)|n50(0|2|5)|n7(0(0|1)|10)|ne((c|m)\-|on|tf|wf|wg|wt)|nok(6|i)|nzph|o2im|op(ti|wv)|oran|owg1|p800|pan(a|d|t)|pdxg|pg(13|\-([1-8]|c))|phil|pire|pl(ay|uc)|pn\-2|po(ck|rt|se)|prox|psio|pt\-g|qa\-a|qc(07|12|21|32|60|\-[2-7]|i\-)|qtek|r380|r600|raks|rim9|ro(ve|zo)|s55\/|sa(ge|ma|mm|ms|ny|va)|sc(01|h\-|oo|p\-)|sdk\/|se(c(\-|0|1)|47|mc|nd|ri)|sgh\-|shar|sie(\-|m)|sk\-0|sl(45|id)|sm(al|ar|b3|it|t5)|so(ft|ny)|sp(01|h\-|v\-|v )|sy(01|mb)|t2(18|50)|t6(00|10|18)|ta(gt|lk)|tcl\-|tdg\-|tel(i|m)|tim\-|t\-mo|to(pl|sh)|ts(70|m\-|m3|m5)|tx\-9|up(\.b|g1|si)|utst|v400|v750|veri|vi(rg|te)|vk(40|5[0-3]|\-v)|vm40|voda|vulc|vx(52|53|60|61|70|80|81|83|85|98)|w3c(\-| )|webc|whit|wi(g |nc|nw)|wmlb|wonu|x700|yas\-|your|zeto|zte\-/i.test(
          a.substr(0, 4),
        )
      )
        check = true;
    })(navigator.userAgent || navigator.vendor || (window as unknown as { opera?: string }).opera || "");
    return check;
  }
}
