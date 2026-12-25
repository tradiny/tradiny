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

import { DequeOfSegmentTrees, type MinMax } from "./tree4";

/** The data-provider surface this handler reads from. */
interface DataProviderLike {
  data: Record<string, unknown>[] | null;
}

/** The chart surface this handler reads from and writes to. */
interface ChartLike {
  panes: { metadata: { dataKeys: { dataKey: string }[] }[] }[];
  dataProvider: DataProviderLike;
  dataCache?: Map<string, DequeOfSegmentTrees>[];
}

interface StripResult<T> {
  undefinedCount: number;
  newArray: T[];
}

/**
 * Maintains per-data-key min/max aggregate caches so range queries (visible
 * extremes, y-domain autoscaling) stay O(log n) as data streams in.
 *
 * Each logical row index is mapped through `shift`, which accounts for the
 * warm-up rows the backend omits for indicator series.
 */
export class CacheHandler {
  private chart: ChartLike;

  constructor(chart: ChartLike) {
    this.chart = chart;
  }

  /** Index of the first row where `dataKey` is defined, or -1 if none. */
  private findFirstDefinedIndex(
    arr: Record<string, unknown>[] | null,
    dataKey: string,
  ): number {
    if (!arr) {
      return -1;
    }
    for (let i = 0; i < arr.length; i++) {
      if (arr[i]![dataKey] !== undefined) {
        return i;
      }
    }
    return -1;
  }

  /** Drops the leading undefined rows and reports how many were dropped. */
  private stripUndefinedFromLeft(arr: (number | undefined)[]): StripResult<number | undefined> {
    let undefinedCount = 0;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] === undefined) {
        undefinedCount++;
      } else {
        break;
      }
    }

    return { undefinedCount, newArray: arr.slice(undefinedCount) };
  }

  /** Rebuilds every cache from scratch. */
  buildCaches(
    dataKeys?: string[] | null,
    _addedFromLeft?: number | undefined,
    _addedFromRight?: number | undefined,
    shift?: number | undefined,
  ): void {
    if (!this.chart.dataCache) {
      this.chart.dataCache = [];
    }
    const cache = this.chart.dataCache;
    const data = this.chart.dataProvider.data ?? [];

    for (let i = 0; i < this.chart.panes.length; i++) {
      if (!cache[i]) {
        cache[i] = new Map<string, DequeOfSegmentTrees>();
      }
    }

    for (let i = 0; i < this.chart.panes.length; i++) {
      const paneCache = cache[i]!;
      for (const metadata of this.chart.panes[i]!.metadata) {
        for (const dataKey of metadata.dataKeys) {
          if (
            dataKeys &&
            dataKeys.length > 0 &&
            !dataKeys.includes(dataKey.dataKey)
          ) {
            if (shift) {
              const firstDefinedIdx = this.findFirstDefinedIndex(
                this.chart.dataProvider.data,
                dataKey.dataKey,
              );
              if (firstDefinedIdx !== -1) {
                paneCache.get(dataKey.dataKey)?.setShift(firstDefinedIdx);
              }
            }
            continue;
          }

          const values = data.map(
            (d) => d[dataKey.dataKey] as number | undefined,
          );
          const o = this.stripUndefinedFromLeft(values);

          const tree = new DequeOfSegmentTrees(dataKey.dataKey);
          tree.append(o.newArray);
          tree.setShift(o.undefinedCount);
          paneCache.set(dataKey.dataKey, tree);
        }
      }
    }
  }

  /**
   * Incrementally extends the caches: prepends rows added on the left, appends
   * rows added on the right, or updates the final row in place.
   */
  buildCachesPartial(
    dataKeys?: string[] | null,
    addedFromLeft?: number | undefined,
    addedFromRight?: number | undefined,
    shift?: number | undefined,
  ): void {
    if (!this.chart.dataCache) {
      this.chart.dataCache = [];
    }
    const cache = this.chart.dataCache;
    const data = this.chart.dataProvider.data ?? [];

    for (let i = 0; i < this.chart.panes.length; i++) {
      if (!cache[i]) {
        cache[i] = new Map<string, DequeOfSegmentTrees>();
      }
    }

    for (let i = 0; i < this.chart.panes.length; i++) {
      const paneCache = cache[i]!;

      for (const dataKey of [...paneCache.keys()]) {
        const existing = paneCache.get(dataKey);

        if (!existing) {
          const values = data.map(
            (d) => d[dataKey] as number | undefined,
          );
          const o = this.stripUndefinedFromLeft(values);

          const tree = new DequeOfSegmentTrees(dataKey);
          tree.append(o.newArray);
          tree.setShift(o.undefinedCount);
          paneCache.set(dataKey, tree);
          continue;
        }

        if (dataKeys && dataKeys.length > 0 && !dataKeys.includes(dataKey)) {
          if (shift) {
            const firstDefinedIdx = this.findFirstDefinedIndex(
              this.chart.dataProvider.data,
              dataKey,
            );
            if (firstDefinedIdx !== -1) {
              existing.setShift(firstDefinedIdx);
            }
          }
          continue;
        }

        if (addedFromLeft) {
          const newValues = data.map(
            (d) => d[dataKey] as number | undefined,
          );
          const o = this.stripUndefinedFromLeft(newValues);
          const trimmed = o.newArray.slice(0, addedFromLeft);

          if (trimmed.length) {
            existing.prepend(trimmed);
          }
          existing.setShift(o.undefinedCount);
        }

        if (addedFromRight) {
          const len = data.length;
          const newValues = data
            .slice(Math.max(0, len - addedFromRight), len)
            .map((d) => d[dataKey] as number | undefined);

          existing.append(newValues);
        }

        if (addedFromRight === 0) {
          const len = data.length;
          const newValues = data
            .slice(len - 1, len)
            .map((d) => d[dataKey] as number | undefined);
          existing.lastDatapointUpdate(newValues);
        }
      }
    }
  }
}

export type { MinMax };
