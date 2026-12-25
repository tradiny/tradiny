"""Type-safety gates for the backend/ code base.

Two enforced invariants:

1. **No unjustified ``Any``.** The project rule (see global memory
   ``feedback/no_any_when_specific_type_exists``): never use ``Any`` when a
   specific type is knowable. ``Any`` is allowed only with an inline
   ``# no-any: <reason>`` justification. ty itself treats ``Any`` as silent,
   so this is enforced by ``check_no_any.py`` via the ast module.

2. **ty check passes.** Full strict mode (``[tool.ty.rules] all = "error"``
   in backend/pyproject.toml) over the whole backend/, excluding
   data_providers/bluefin.py.

Run with:  cd backend && python3 -m pytest tests/ -v
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent


def test_no_unjustified_any() -> None:
    """Every ``Any`` in backend/ must carry a ``# no-any: <reason>`` comment."""
    sys.path.insert(0, str(BACKEND))
    try:
        from check_no_any import check_paths
    finally:
        sys.path.pop(0)

    violations = check_paths([str(BACKEND)])
    assert not violations, (
        f"{len(violations)} unjustified Any use(s). Any is a last resort; "
        "if a specific type is knowable, use it. If Any is genuinely "
        "unavoidable, add an inline justification comment:\n"
        "    x: Any  # no-any: <why no specific type exists>\n\n"
        + "\n".join(violations)
    )


def test_ty_check_passes() -> None:
    """ty check (full strict) must report no diagnostics for backend/."""
    ty = shutil.which("ty")
    assert ty is not None, "ty is not installed or not on PATH"

    result = subprocess.run(
        [ty, "check", "--output-format", "concise", str(BACKEND)],
        capture_output=True,
        text=True,
        cwd=str(BACKEND),
    )
    output = (result.stdout + result.stderr).strip()
    assert result.returncode == 0 and "All checks passed" in output, (
        "ty check failed:\n" + output
    )
