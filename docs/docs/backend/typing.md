# Backend Type Safety

The entire `backend/` code base is strictly typed. Every function, parameter,
and return annotation is checked by [ty](https://github.com/astral-sh/ty),
Astral's type checker, in full strict mode. Two automated gates enforce this
and run as part of the test suite.

## Enforcement Gates

Both gates run through pytest:

```
cd backend && python3 -m pytest tests/ -v
```

1. **`ty check`** — full strict mode over all of `backend/`. Configuration
    lives in `backend/pyproject.toml`:

    ```toml
     [tool.ty.environment]
     python-version = "3.15"

     [tool.ty.src]
     exclude = ["data_providers/bluefin.py"]

     [tool.ty.rules]
     all = "error"
    ```

    Run it directly with `ty check --output-format concise`. The expected
    result is zero diagnostics.

1. **`check_no_any.py`** — enforces the project's no-`Any` rule (see below).
    Run it directly with `python3 check_no_any.py`.

## The No-`Any` Rule

Never use `Any` when a specific type is knowable. `ty` itself treats `Any`
as silent — it never flags it — so this rule is enforced outside ty by
`backend/check_no_any.py`, which parses the code with the `ast` module and
flags every `Any` in a code position (annotations, aliases, casts) that does
not carry an inline justification comment:

```python
def handle(x: Any) -> None: ...  # no-any: untrusted JSON input values
```

`Any` is only acceptable when a specific type is genuinely unknowable, and
every such use must explain why:

- untrusted input values (arbitrary JSON from clients or external APIs)
- decorator and wrapper `Callable[..., Any]` signatures where the wrapped
    callable's shape is not fixed
- heterogeneous containers where members have unrelated types
- a single `cast()` at the one creation point of an untypeable library
    object (for example, a multiprocessing `Manager` proxy)
- provably wrong type-narrowing by the checker, worked around with a
    precise `# ty: ignore[rule-name]` comment (the rule name must match
    exactly, or the ignore itself becomes an error)

Prefer the narrowest honest container: `dict[str, object]` or a
`TypedDict`, not bare `Any`. Shared shapes (TypedDicts such as
`AlertTask`, `DataProviderCatalogRow`, `KlineEvent`, `KlinePayload`) live
in `backend/app_types.py` — import them from there rather than
re-defining them per module.

## Conventions

- Every module starts with `from __future__ import annotations`.
- Every overriding method is decorated with `@override`.
- Provider queue attributes are annotated via the `QueueType` alias in
    `backend/provider.py` (`QueueType = MPQueue`), because
    `multiprocessing.Queue` is a factory function at runtime and cannot be
    subscripted directly.
- `backend/data_providers/bluefin.py` is excluded from type checking: it
    is unfinished dead code that imports removed packages. Do not add new
    dependencies on it.

## Runtime Compatibility

The type checker targets Python 3.15 typeshed, but the code must also run
on Python 3.12 (the local runtime). Annotations that pass `ty` can still
crash at runtime on older interpreters — for example, stdlib generics that
are only subscriptable at runtime from 3.13. When in doubt, verify against
the runtime you ship, not just the checker.
