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

/**
 * A deque of segment trees for range min/max queries.
 *
 * This is an older, simpler implementation than tree4.ts. It stores the
 * original data separately and filters out null/undefined values, which makes
 * it less memory-efficient but simpler to reason about.
 */
class SegmentTree {
  private data: number[];
  private n: number;
  private minTree: number[];
  private maxTree: number[];

  constructor(data: (number | undefined | null)[]) {
    this.data = data.filter((x): x is number => x !== undefined && x !== null);
    this.n = this.data.length;
    this.minTree = new Array(4 * this.n).fill(Infinity);
    this.maxTree = new Array(4 * this.n).fill(-Infinity);
    this.build();
  }

  /** Number of leaves in the underlying array. */
  get leafCount(): number {
    return this.n;
  }

  /** The filtered data array (null/undefined removed). */
  get filteredData(): number[] {
    return this.data;
  }

  private build(): void {
    for (let i = 0; i < this.n; i++) {
      this.minTree[this.n + i] = this.data[i]!;
      this.maxTree[this.n + i] = this.data[i]!;
    }

    for (let i = this.n - 1; i > 0; --i) {
      this.minTree[i] = Math.min(this.minTree[i * 2]!, this.minTree[i * 2 + 1]!);
      this.maxTree[i] = Math.max(this.maxTree[i * 2]!, this.maxTree[i * 2 + 1]!);
    }
  }

  private queryRangeMin(l: number, r: number): number {
    l += this.n;
    r += this.n;
    let res = Infinity;

    while (l <= r) {
      if (l % 2 === 1) {
        res = Math.min(res, this.minTree[l]!);
        l++;
      }
      if (r % 2 === 0) {
        res = Math.min(res, this.minTree[r]!);
        r--;
      }
      l = l >> 1;
      r = r >> 1;
    }
    return res;
  }

  private queryRangeMax(l: number, r: number): number {
    l += this.n;
    r += this.n;
    let res = -Infinity;

    while (l <= r) {
      if (l % 2 === 1) {
        res = Math.max(res, this.maxTree[l]!);
        l++;
      }
      if (r % 2 === 0) {
        res = Math.max(res, this.maxTree[r]!);
        r--;
      }
      l = l >> 1;
      r = r >> 1;
    }
    return res;
  }

  queryMin(L: number, R: number): number {
    return this.queryRangeMin(L, R);
  }

  queryMax(L: number, R: number): number {
    return this.queryRangeMax(L, R);
  }
}

/**
 * A deque of segment trees, each holding up to `segmentSize` values,
 * supporting O(log n) range min/max queries across the entire logical range.
 */
export class DequeOfSegmentTrees {
  private segmentSize: number;
  private deque: SegmentTree[] = [];
  private shift = 0;

  constructor(segmentSize: number) {
    this.segmentSize = segmentSize;
  }

  shifted(shift: number): void {
    this.shift = shift;
  }

  prepend(data: (number | undefined | null)[]): void {
    if (
      this.deque.length === 0 ||
      this.deque[0]!.filteredData.length + data.length > this.segmentSize
    ) {
      this.deque.unshift(new SegmentTree(data));
    } else {
      const newData = data
        .filter((x): x is number => x !== undefined && x !== null)
        .concat(this.deque[0]!.filteredData);
      this.deque[0] = new SegmentTree(newData);
    }
  }

  append(data: (number | undefined | null)[]): void {
    if (
      this.deque.length === 0 ||
      this.deque[this.deque.length - 1]!.filteredData.length + data.length >
        this.segmentSize
    ) {
      this.deque.push(new SegmentTree(data));
    } else {
      const newData = this.deque[this.deque.length - 1]!.filteredData.concat(
        data.filter((x): x is number => x !== undefined && x !== null),
      );
      this.deque[this.deque.length - 1] = new SegmentTree(newData);
    }
  }

  queryMin(startIdx: number, endIdx: number): number {
    startIdx -= this.shift;
    endIdx -= this.shift;

    let result = Infinity;
    let currentIndex = 0;

    for (const tree of this.deque) {
      const currentSize = tree.leafCount;

      const treeStart = Math.max(0, startIdx - currentIndex);
      const treeEnd = Math.min(currentSize - 1, endIdx - currentIndex);

      if (treeStart <= treeEnd) {
        result = Math.min(result, tree.queryMin(treeStart, treeEnd));
      }
      currentIndex += currentSize;
      if (currentIndex > endIdx) break;
    }

    return result;
  }

  queryMax(startIdx: number, endIdx: number): number {
    startIdx -= this.shift;
    endIdx -= this.shift;

    let result = -Infinity;
    let currentIndex = 0;

    for (const tree of this.deque) {
      const currentSize = tree.leafCount;

      const treeStart = Math.max(0, startIdx - currentIndex);
      const treeEnd = Math.min(currentSize - 1, endIdx - currentIndex);

      if (treeStart <= treeEnd) {
        result = Math.max(result, tree.queryMax(treeStart, treeEnd));
      }
      currentIndex += currentSize;
      if (currentIndex > endIdx) break;
    }

    return result;
  }
}
