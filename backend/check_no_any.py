#!/usr/bin/env python3
"""Enforce the project's no-Any rule: `Any` may only appear in backend/ when
it is genuinely unavoidable, and every such use must carry an inline
justification comment: ``# no-any: <reason>``.

ty itself treats Any as silent (no rule flags it), so this check lives
outside ty and runs alongside `ty check`.

Uses the ast module, so string literals, comments and docstrings never
trigger a false positive — only real code positions (annotations, aliases,
casts) do.

Usage:
    python3 check_no_any.py            # check backend/ (excluding bluefin.py)
    python3 check_no_any.py path...   # check specific files/dirs
"""

from __future__ import annotations

import ast
import sys
from pathlib import Path
from typing import override

# Files excluded from the sweep (unfinished dead code, kept as-is by request).
EXCLUDED = {"bluefin.py"}


class AnyVisitor(ast.NodeVisitor):
    def __init__(self) -> None:
        self.hits: list[int] = []

    @override
    def visit_Name(self, node: ast.Name) -> None:
        # `from typing import Any` binds the name; every use of it in an
        # annotation/alias/cast is a Name node with id == "Any".
        if node.id == "Any":
            self.hits.append(node.lineno)
        self.generic_visit(node)

    @override
    def visit_Attribute(self, node: ast.Attribute) -> None:
        # `typing.Any` used as Attribute(value=Name('typing'), attr='Any'):
        # the value Name is not "Any", so check the attribute name too.
        if node.attr == "Any":
            self.hits.append(node.lineno)
        self.generic_visit(node)


def iter_python_files(paths: list[str]) -> list[Path]:
    files: list[Path] = []
    for p in paths:
        path = Path(p)
        if path.is_file():
            files.append(path)
        elif path.is_dir():
            for f in sorted(path.rglob("*.py")):
                if f.name in EXCLUDED or f.name == Path(__file__).name:
                    continue
                files.append(f)
    return files


def check_file(path: Path) -> list[str]:
    violations: list[str] = []
    try:
        source = path.read_text(encoding="utf-8")
    except OSError as e:
        return [f"{path}: cannot read ({e})"]

    try:
        tree = ast.parse(source)
    except SyntaxError as e:
        return [f"{path}: syntax error ({e})"]

    visitor = AnyVisitor()
    visitor.visit(tree)

    lines = source.splitlines()
    reported: set[int] = set()
    for lineno in visitor.hits:
        line = lines[lineno - 1] if lineno - 1 < len(lines) else ""
        if "# no-any:" not in line and lineno not in reported:
            reported.add(lineno)
            violations.append(f"{path}:{lineno}: {line.strip()}")
    return violations


def main() -> int:
    paths = sys.argv[1:] if len(sys.argv) > 1 else [str(Path(__file__).parent)]
    violations = check_paths(paths)

    if violations:
        print(f"Found {len(violations)} unjustified Any use(s):")
        for v in violations:
            print(f"  {v}")
        print(
            "\nAny is a last resort. If a specific type is knowable, use it.\n"
            "If Any is genuinely unavoidable, add an inline justification:\n"
            "    x: Any  # no-any: <why no specific type exists>"
        )
        return 1

    print(f"No unjustified Any uses checked.")
    return 0


def check_paths(paths: list[str]) -> list[str]:
    """Return the list of unjustified Any violations for the given paths."""
    files = iter_python_files(paths)
    violations: list[str] = []
    for f in files:
        violations.extend(check_file(f))
    return violations


if __name__ == "__main__":
    sys.exit(main())
