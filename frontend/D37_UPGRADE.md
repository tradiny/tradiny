# d3 v6.7.0 → v7.9.2 Upgrade — State & Results

Date: 2026-12-23. Status: COMPLETE (automated verification passed; manual testing pending).

## What changed

- `frontend/package.json`: `"d3": "^6.7.0"` → `"7.9.2"` (pinned). Lockfile updated via `npm install` (lockfile is gitignored).
- **Zero source edits.** No app code (`frontend/chart/**`, `frontend/ws.js`) and no vendored d3fc code required changes.

## Why no source changes were needed (verified)

1. **Event API**: app already uses the v6 event-first `.on()` signatures everywhere; zero uses of removed APIs (`d3.event`, `d3.mouse`, `d3.touches`, `d3.sourceEvent`, `d3.clientPoint`) — verified by grep.
2. **Scales**: only `scaleLinear`/`scaleLog` (chart/axis.js); no ordinal/point scales, so the v7 InternMap domain-keying change is irrelevant. No `d3.bin` usage.
3. **UMD dist still shipped**: d3@7.9.2 includes `dist/d3.js` + `dist/d3.min.js`; webpack copy pattern and example pages referencing `/node_modules/d3/dist/d3*.js` keep working.
4. **d3-selection@3 still exports `selection`** (needed by `vendor/d3fc/series/src/autoBandwidth.js`) — verified at runtime.
5. **Dual d3 topology unchanged**: app uses global `window.d3` (UMD); vendored d3fc bundles its own v7 subpackage copies. Both upgraded together by one `npm install`. Cross-instance interop safe (DOM nodes, structural Transform, events only).
6. **U+2212 minus sign** in tick labels is a d3-format 2 (v6) change already in effect before this upgrade — not a v7 regression.

## Resolved subpackage versions (lockfile)

d3 7.9.2; d3-array 3.2.5; d3-axis 3.0.1; d3-dispatch 3.0.2; d3-drag 3.0.1;
d3-format 3.1.3; d3-interpolate 3.0.2; d3-path 3.1.1; d3-scale 4.0.3;
d3-scale-chromatic 3.1.1; d3-selection 3.0.1; d3-shape 3.2.1; d3-time 3.1.1;
d3-time-format 4.1.1; d3-timer 3.0.2; d3-transition 3.0.2; d3-zoom 3.0.1.

## Verification performed

- Dev build: `webpack compiled successfully` (0 warnings/errors affecting app).
- Production build: compiles; only the 3 pre-existing bundle-size warnings.
- `dist/js/d3.min.js` reports version 7.9.2.
- Headless-Chromium smoke test (mock WebSocket backend feeding 500 synthetic
  OHLC candles): chart initializes, candlestick + volume render
  (`svg=14 path=47 rect=1 panes=1`), `window.d3.version === "7.9.2"`, zero JS errors.
- Service worker (`static/service-worker.js`) only handles push notifications — no asset caching, no stale-cache risk.

## Manual test list (for user)

- Zoom/pan on charts (d3-zoom 3 default filter/wheelDelta behavior).
- Pane delimiter drag resize.
- Drawing tools (pointer/drag paths).
- Touch zoom on mobile.
- Axis tick label appearance (unchanged from v6 baseline).

## Cleanup

Smoke harness lived in `/home/dash/.qwen/tmp/d3v7-smoke/` (deleted after verification).
This file can be deleted once manual testing confirms the upgrade.
