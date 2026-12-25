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

/** One candle's min/max pair as stored in the segment tree leaves. */
export interface MinMax {
  min: number;
  max: number;
}

/** An associative reduction over leaves, with an identity element. */
export interface CombineFn {
  combine(a: MinMax, b: MinMax): MinMax;
  identity: MinMax;
}

/**
 * An iterative segment tree over min/max pairs, supporting O(log n) range
 * min/max queries and O(log n) point updates.
 */
class SegmentTree {
  private buf: MinMax[];
  private _n: number;
  private fn: CombineFn;

  constructor(data: MinMax[], fn: CombineFn) {
    this._n = data.length;
    const buf: MinMax[] = new Array(this._n << 1);

    for (let i = 0; i < this._n; ++i) buf[i + this._n] = data[i]!;
    for (let i = this._n - 1; i > 0; --i) {
      buf[i] = fn.combine(buf[i << 1]!, buf[(i << 1) | 1]!);
    }

    this.buf = buf;
    this.fn = fn;
  }

  /** Number of leaves in the underlying array. */
  get n(): number {
    return this._n;
  }

  /** Replaces the leaf at logical index `i` and re-derives its ancestors. */
  update(i: number, v: MinMax): void {
    i += this.n;
    this.buf[i] = v;
    for (; i > 1; i >>= 1) {
      this.buf[i >> 1] = this.fn.combine(this.buf[i]!, this.buf[i ^ 1]!);
    }
  }

  /** Min/max over the half-open logical range [l, r). */
  query(l: number, r: number): MinMax {
    let res: MinMax = this.fn.identity;

    for (l += this.n, r += this.n; l < r; l >>= 1, r >>= 1) {
      if (l & 1) res = this.fn.combine(res, this.buf[l++]!);
      if (r & 1) res = this.fn.combine(res, this.buf[--r]!);
    }

    return res;
  }
}

const ops: CombineFn = {
  combine(a, b) {
    return {
      min: a.min < b.min ? a.min : b.min,
      max: a.max > b.max ? a.max : b.max,
    };
  },
  identity: {
    min: Number.MAX_SAFE_INTEGER,
    max: Number.MIN_SAFE_INTEGER,
  },
};

/**
 * A deque of segment trees, one per contiguous block of appended/prepended
 * data, presented to callers as a single logically-indexed sequence.
 *
 * `shift` offsets the logical index space so that leading rows the backend
 * omitted (warm-up bars for indicators) can be skipped without copying data.
 */
export class DequeOfSegmentTrees {
  private id: string;
  private segmentTrees: SegmentTree[] = [];
  private totalSize = 0;
  private fn: CombineFn = ops;
  private shift = 0;

  constructor(id: string) {
    this.id = id;
  }

  setShift(shift: number): void {
    this.shift = shift;
  }

  /**
   * Replaces NaN mins with the nearest available value, preferring the
   * preceding one when the run is centred on the current index.
   */
  private replaceNaNs(data: MinMax[]): MinMax[] {
    const length = data.length;
    let i = 0;

    while (i < length) {
      if (!Number.isNaN(data[i]!.min)) {
        i++;
        continue;
      }

      // Walk back to the previous defined value, then forward to the next one.
      let prevIdx = i - 1;
      while (prevIdx >= 0 && Number.isNaN(data[prevIdx]!.min)) prevIdx--;
      let nextIdx = i;
      while (nextIdx < length && Number.isNaN(data[nextIdx]!.min)) nextIdx++;

      const prevValue = prevIdx >= 0 ? data[prevIdx]!.min : NaN;
      const nextValue = nextIdx < length ? data[nextIdx]!.min : NaN;

      let replacement: number;
      if (!Number.isNaN(prevValue) && !Number.isNaN(nextValue)) {
        const distToPrev = i - prevIdx;
        const distToNext = nextIdx - i;
        replacement = distToPrev <= distToNext ? prevValue : nextValue;
      } else if (!Number.isNaN(prevValue)) {
        replacement = prevValue;
      } else if (!Number.isNaN(nextValue)) {
        replacement = nextValue;
      } else {
        // The whole array is undefined for this key; nothing to borrow from.
        i++;
        continue;
      }

      for (; i < length && Number.isNaN(data[i]!.min); i++) {
        data[i]!.min = replacement;
        data[i]!.max = replacement;
      }
    }

    return data;
  }

  /** Overwrites the final logical row in place. */
  lastDatapointUpdate(data: (number | undefined)[]): void {
    if (data.length !== 1) {
      throw new Error(
        `${this.id}: lastDatapointUpdate expects exactly one element`,
      );
    }

    const lastTree = this.segmentTrees[this.segmentTrees.length - 1];
    if (!lastTree || lastTree.n === 0) {
      return;
    }

    const value = Number.isNaN(Number(data[0])) ? NaN : Number(data[0]);
    const processed = this.replaceNaNs([{ min: value, max: value }]);
    lastTree.update(lastTree.n - 1, processed[0]!);
  }

  append(data: (number | undefined)[]): void {
    const processedData = this.replaceNaNs(
      data.map((value) => {
        const n = Number(value);
        return { min: n, max: n };
      }),
    );
    this.segmentTrees.push(new SegmentTree(processedData, this.fn));
    this.totalSize += data.length;
  }

  prepend(data: (number | undefined)[]): void {
    const processedData = this.replaceNaNs(
      data.map((value) => {
        const n = Number(value);
        return { min: n, max: n };
      }),
    );
    this.segmentTrees.unshift(new SegmentTree(processedData, this.fn));
    this.totalSize += data.length;
  }

  /**
   * Min/max over the logical range [l, r). Returns the identity element
   * (min > max) when the range is empty or the cache holds no data.
   */
  query(l: number, r: number): MinMax {
    const left = Math.round(l) - this.shift;
    const right = Math.min(Math.round(r) - this.shift, this.totalSize);

    if (left >= right || this.totalSize === 0) {
      return { min: Number.MAX_SAFE_INTEGER, max: Number.MIN_SAFE_INTEGER };
    }

    let res: MinMax = {
      min: Number.MAX_SAFE_INTEGER,
      max: Number.MIN_SAFE_INTEGER,
    };
    let currentSize = 0;

    for (const segmentTree of this.segmentTrees) {
      const treeSize = segmentTree.n;
      const treeL = Math.max(0, left - currentSize);
      const treeR = Math.min(treeSize, right - currentSize);

      if (treeL < treeR) {
        res = this.fn.combine(res, segmentTree.query(treeL, treeR));
      }

      currentSize += treeSize;
      if (currentSize >= right) break;
    }

    return res;
  }
}
