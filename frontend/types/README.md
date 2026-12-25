# Frontend type conventions

This directory holds every type that is **not** attached to a single module.
The rules below exist so a type always has exactly one obvious home.

## Where a type lives

| Kind of type | Location | Example |
| --- | --- | --- |
| Shapes crossing the WebSocket boundary | `types/backend.ts` | `DataInitMessage`, `CandleRow` |
| Shapes shared by 2+ chart modules | `types/chart.ts` | `PixelRange`, `DataRange` |
| A type used by exactly one module | declared inline in that module, **not exported** unless a consumer needs it | a private helper interface |
| Ambient declarations for non-TS assets | `types/ambient.d.ts` | `*.html`, `*.css`, `vendor/d3fc` |
| Types describing vendored third-party code | `vendor/<pkg>/types.d.ts` | `vendor/d3fc/types.d.ts` |

## Rules

1. **One owner per type.** A type is declared once and imported everywhere
   else. Never re-declare a shape that already exists in `types/`.
2. **Types cross the boundary explicitly.** Anything that arrives from the
   backend is described in `types/backend.ts`, mirroring the payloads produced
   by `backend/app/handlers.py` and the provider `format_datapoint` methods.
   If the backend changes shape, that file is the single place to update.
3. **Prefer `null` over `undefined`** for "absent" in data that comes from
   the wire, so callers check one falsy value instead of two.
4. **No `any` without a reason.** When a third-party boundary genuinely cannot
   be typed, use `unknown` and narrow, or add a documented `any` with a
   comment explaining why.
5. **Vendored code stays byte-for-byte upstream.** Its types live in a sibling
   `types.d.ts` and are never merged into the vendored source files.
6. **App modules are `.ts`.** Every file under `chart/` and the root-level
   app modules is TypeScript; only `vendor/` and `static/` stay JavaScript.

## Module layout

```
frontend/
  types/
    backend.ts      # wire protocol shapes (backend -> frontend)
    chart.ts        # shapes shared across chart modules
    ambient.d.ts    # *.html, *.css, vendor module declarations
    d3fc.d.ts       # structural types for vendored d3fc
  chart/*.ts        # app modules (TypeScript)
  vendor/d3fc/      # untouched upstream JS + its own types.d.ts
```