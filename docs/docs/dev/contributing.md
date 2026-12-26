Please fork our repository, implement the additions or changes you need, and then create a pull request. We are very open to merging your code into the upstream.

All new features should be configurable. After implementing the changes, ensure there is a configuration variable to enable or disable them. For example, if you do not provide `POLYGON_IO_API_KEY`, this data source will not be used.

### Code Formatting Guidelines

#### Frontend Formatting

To ensure consistent code style in the Frontend, please execute the following command after making any code changes:

```
npm run format
```

#### Frontend Type Safety

The whole `frontend/` code base is written in strict TypeScript and enforced by the TypeScript compiler. Before submitting a pull request, make sure the check passes:

```
cd frontend && npm run typecheck
```

This runs `tsc --noEmit` over all sources; the expected result is zero diagnostics. See the Type Safety and Tests page under Frontend for the conventions and the no-unneeded-`any` rule behind them.

#### Backend Formatting

For maintaining uniformity in the Backend codebase, please use the `black` formatter. Follow these steps:

1. Install `black` if you haven't already:

    pip install black

1. Format your code by running:

    black .

#### Backend Type Safety

The whole `backend/` code base is strictly typed and enforced by two automated gates. Before submitting a pull request, make sure both pass:

```
cd backend && python3 -m pytest tests/ -v
```

This runs `ty check` (full strict mode, zero diagnostics expected) and the no-`Any` rule check (`check_no_any.py`). See the Type Safety and Tests page under Backend for the conventions and the rule behind them.

#### Docs Formatting

Documentation is formatted using `mdformat` to maintain clarity and consistency in our Markdown files. Please run the following command to format your documentation:

```
mdformat .
```

Following these guidelines helps keep the codebase clean, readable, and easier to navigate for all contributors.
