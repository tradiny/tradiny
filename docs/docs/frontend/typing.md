# Frontend Type Safety

The entire `frontend/` code base is written in strict TypeScript. All chart
sources are `.ts` modules compiled by webpack, and the type checker runs over
them with `tsc` in full strict mode. Zero diagnostics is the expected result
at all times.

## Enforcement Gate

```
cd frontend && npm run typecheck
```

This runs `tsc --noEmit` (TypeScript ~7) against `frontend/tsconfig.json`,
which enables `strict` plus the stricter flags:
`noImplicitAny`, `strictNullChecks`, `strictFunctionTypes`,
`strictBindCallApply`, `strictPropertyInitialization`, `noImplicitThis`,
`useUnknownInCatchVariables`, `noUnusedLocals`, `noUnusedParameters`,
`noImplicitReturns`, `noImplicitOverride`, `noFallthroughCasesInSwitch`.
There is no `allowJs` escape hatch — every frontend source file is `.ts`.

## The No-Unnecessary-`any` Rule

The same rule as the backend applies: never use `any` when a specific type is
knowable. TypeScript does not flag `any` for you, so treat it as a review
finding, not a compiler diagnostic. Acceptable uses are genuinely unbounded
boundaries:

- untrusted input values (arbitrary JSON arriving over the WebSocket)
- d3 event/callback parameters whose shape is fixed by the library — prefer
    the typed generics from `@types/d3` (`d3.DragBehavior`,
    `d3.SelectorAll`, ...) before reaching for `unknown` or `any`
- one `as unknown as` cast at a boundary return where the runtime shape is
    verified elsewhere

Prefer the narrowest honest type: a `TypedDict`-style interface in
`frontend/types/`, a union of literals, or a precise generic — not `any`.
Shared wire shapes (`BackendMessage`, chart configuration, drawing objects)
live in `frontend/types/` — import them from there rather than re-defining
them per module.

## Conventions

- Every d3 callback that uses `this` is typed with `this: BaseType` to avoid
    the `ValueFn` `this`-mismatch.
- Drag behaviors pin their generics explicitly
    (`d3.DragBehavior<HTMLElement, unknown, unknown>` and
    `d3.drag<HTMLElement, unknown>()` at the call site).
- Handlers that are always assigned by `initialize()` may use the non-null
    assertion `!` where TypeScript cannot see the assignment.
- The vendored d3fc library keeps its hand-written declarations in
    `frontend/vendor/d3fc/types.d.ts`; extend that file when you touch it.
- The bundle entry is `frontend/index.ts`; `tsconfig.json`'s `include` list
    enumerates the source roots — add new top-level modules there.
