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

import addTmpl from "./templates/add.html";
import alertTmpl from "./templates/alert.html";
import settingsTmpl from "./templates/settings.html";

import dataSearchResultsTmpl from "./templates/data-search-results.html";
import dataTmpl from "./templates/data.html";
import dataTableTmpl from "./templates/data-table.html";

import indicatorsSearchResultsTmpl from "./templates/indicators-search-results.html";
import indicatorTmpl from "./templates/indicator.html";

import lineTmpl from "./templates/line.html";
import textTmpl from "./templates/text.html";
import saveTmpl from "./templates/save.html";

import alertRuleTmpl from "./templates/alert-rule.html";

import promptTmpl from "./templates/prompt.html";

type TemplateName =
  | "add"
  | "settings"
  | "data-search-results"
  | "data"
  | "data-table"
  | "indicators-search-results"
  | "indicator"
  | "line"
  | "text"
  | "save"
  | "alert"
  | "alert-rule"
  | "prompt";

/** Compiled `tmpl` helper exposed by the bundled tmpl UMD script. */
declare function tmpl(text: string, data: unknown): string;

type RenderCallback = (html: string) => void;

/**
 * Renders the `tmpl` templates the chart UI is built from.
 *
 * Known templates are bundled at build time via raw-loader. Anything else is
 * fetched from the server at runtime and cached for the rest of the session.
 */
export class Renderer {
  private chart: { elementId: string };
  private templateCache: Map<string, string> = new Map();

  constructor(chart: { elementId: string }) {
    this.chart = chart;
    this.templateCache.set("add", addTmpl);
    this.templateCache.set("settings", settingsTmpl);
    this.templateCache.set("data-search-results", dataSearchResultsTmpl);
    this.templateCache.set("data", dataTmpl);
    this.templateCache.set("data-table", dataTableTmpl);
    this.templateCache.set("indicators-search-results", indicatorsSearchResultsTmpl);
    this.templateCache.set("indicator", indicatorTmpl);
    this.templateCache.set("line", lineTmpl);
    this.templateCache.set("text", textTmpl);
    this.templateCache.set("save", saveTmpl);
    this.templateCache.set("alert", alertTmpl);
    this.templateCache.set("alert-rule", alertRuleTmpl);
    this.templateCache.set("prompt", promptTmpl);
  }

  render(template: TemplateName, object: unknown, callback: RenderCallback): void;
  render(template: string, object: unknown, callback: RenderCallback): void;
  render(template: string, object: unknown, callback: RenderCallback): void {
    const cached = this.templateCache.get(template);
    if (cached !== undefined) {
      callback(tmpl(cached, object));
      return;
    }

    d3.text(`templates/${template}.html`, { method: "GET" })
      .then((rawData: string) => {
        this.templateCache.set(template, rawData);
        callback(tmpl(rawData, object));
      })
      .catch((error: unknown) => {
        console.error(`Failed to load template "${template}":`, error);
      });
  }

  openTab(evt: MouseEvent, tabName: string): void {
    const chartEl = d3.select(`#${this.chart.elementId}`);
    chartEl.selectAll(".tabcontent").style("display", "none");
    chartEl.selectAll(".tablinks").classed("active", false);
    chartEl.select("." + tabName).style("display", "block");
    d3.select(evt.currentTarget as Element).classed("active", true);
  }
}
