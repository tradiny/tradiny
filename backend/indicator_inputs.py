# This software is licensed under a dual-license model:
# 1. Under the Affero General Public License (AGPL) for open-source use.
# 2. With additional terms tailored to individual users (e.g., traders and investors):
#
#    - Individual users may use this software for personal profit (e.g., trading/investing)
#      without releasing proprietary strategies.
#
#    - Redistribution, public tools, or commercial use require compliance with AGPL
#      or a commercial license. Contact: license@tradiny.com
#
# For full details, see the LICENSE.md file in the root directory of this project.

"""Validate indicator inputs against the indicator's declared ``space``.

An indicator input can arrive from a stored scan config that was written by an
older frontend, or by a hand-built MCP request, and nothing upstream checks it.
RSI declares ``drift`` with ``space: list(range(1, 10))`` but pandas_ta_classic
rejects ``drift=0`` outright; the resulting exception was swallowed by
``send_indicator_data``, which in turn poisoned the indicator cache. Clamping at
this boundary keeps a bad stored config from becoming a per-call failure.
"""

from __future__ import annotations

import logging
from typing import cast

from app_types import IndicatorInput, IndicatorInputDescriptor

from cache import suppress_repeated


def _as_number(value: object) -> float | None:
    try:
        return float(cast(str | float | int, value))
    except (TypeError, ValueError):
        return None


def _is_whole(value: object) -> bool:
    number = _as_number(value)
    return number is not None and float(number).is_integer()


def declared_inputs(indicator: object) -> list[IndicatorInputDescriptor] | None:
    """The indicator's input descriptors, from whichever copy is available.

    Three shapes reach this layer: a DB-sourced entity carrying
    ``details.inputs``, an in-memory entity built by the MCP/scan path that
    nests the catalog entry under ``indicator``, and a bare indicator class.
    Prefer the live class attributes when present, since those always carry
    ``space`` (the DB copy may predate it).
    """
    if not isinstance(indicator, dict):
        # Defensive: the signature types indicator as dict[str, Any], but this
        # module is also called from paths that pass an indicator class or a
        # non-dict entity, so keep the runtime guard.
        return None

    klass = indicator.get("klass")
    inputs = getattr(klass, "inputs", None)
    if isinstance(inputs, (list, tuple)) and inputs:
        return list(inputs)

    details = indicator.get("details")
    if isinstance(details, dict):
        inputs = details.get("inputs")
        if isinstance(inputs, (list, tuple)) and inputs:
            return list(inputs)

    nested = indicator.get("indicator")
    if isinstance(nested, dict):
        return declared_inputs(nested)

    return None


def validate_inputs(
    inputs: dict[str, IndicatorInput], declared: list[IndicatorInputDescriptor] | None
) -> dict[str, IndicatorInput]:
    """Return a copy of ``inputs`` coerced onto each input's declared space.

    ``declared`` is the indicator's ``inputs`` list of
    ``{"name", "space", "default"}`` descriptors. Unknown inputs pass through
    untouched, and an indicator that declares no space is left as-is, so this
    is safe to call on every request.
    """
    if declared is None or not declared:
        return inputs
    if not isinstance(inputs, dict):
        # Defensive: every caller passes a dict, but the signature allows
        # Mapping-like inputs; keep the guard rather than trust the type.
        return inputs

    validated: dict[str, IndicatorInput] = {}
    changed = False

    for name, value in inputs.items():
        descriptor = next(
            (d for d in declared if d.get("name") == name),
            None,
        )
        if descriptor is None:
            validated[name] = value
            continue

        space = descriptor.get("space")
        coerced = _coerce(value, space, descriptor)
        if coerced != value:
            changed = True
            logging.debug(
                "Clamped indicator input %r from %r onto its declared space",
                name,
                value,
            )
        validated[name] = coerced

    # Fill any declared input the caller omitted with its default. A stale
    # frontend bundle or DB entity can send a partial inputs dict; calc() then
    # raises "missing required positional argument", send_indicator_data
    # returns None, and the client silently renders nothing (the symptom users
    # report as "indicators show no readings"). Supplying defaults here keeps
    # calc() callable no matter how incomplete the request is.
    for descriptor in declared:
        name = cast(str, descriptor.get("name"))
        if name in validated:
            continue
        default = descriptor.get("default")
        if isinstance(default, (list, tuple)) and default:
            first: IndicatorInput = cast(IndicatorInput, default[0])
            validated[name] = first
            changed = True
            logging.debug(
                "Filled missing indicator input %r with its default %r",
                name,
                default[0],
            )

    if changed:
        suppress_repeated("adjusted indicator inputs at the boundary")

    return validated


def _coerce(
    value: IndicatorInput, space: object, descriptor: IndicatorInputDescriptor
) -> IndicatorInput:
    """Map ``value`` onto ``space``: nearest allowed value, else the default."""
    if not isinstance(space, (list, tuple)) or not space:
        return value

    number = _as_number(value)
    if number is None:
        return value

    # Integer-valued spaces describe counts/flags. A float that is not a whole
    # number has no meaningful nearest neighbour for e.g. `length`, so fall
    # back to the declared default rather than guessing.
    nearest = min(space, key=lambda allowed: abs((_as_number(allowed) or 0.0) - number))
    nearest_number = _as_number(nearest)
    if nearest_number is None:
        return value

    is_int_space = all(_is_whole(a) for a in space)
    if is_int_space and not float(number).is_integer():
        default = descriptor.get("default")
        if isinstance(default, (list, tuple)) and default:
            return cast(IndicatorInput, default[0])
    return cast(IndicatorInput, nearest)
