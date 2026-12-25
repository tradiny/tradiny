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

from __future__ import annotations

import logging
from typing import cast

from app_types import IndicatorCatalog, Rule


def get_key(indicators: IndicatorCatalog, side: str, rule: Rule) -> tuple[str, str | None]:
    type_key = f"type{side}"
    if rule[type_key] == "indicator":
        indicator_key = f"indicator{side}"
        output_key = f"output{side}"
        base = indicators[rule[indicator_key]]["indicator"]["id"]
        output = rule[output_key]

        inputs = indicators[rule[indicator_key]]["indicator"]["inputs"]
        input_text = ", ".join(f"{key}={value}" for key, value in inputs.items())
        indicator_name = indicators[rule[indicator_key]]["indicator"]["indicator"][
            "name"
        ]
        label = f"{indicator_name} {output} {input_text}"

        return f"{base}-{output}", label
    elif rule[type_key] == "data":
        source = f"source{side}"
        name = f"name{side}"
        interval = f"interval{side}"
        key = f"key{side}"

        label = f"{rule[key]}"
        return f"{rule[source]}-{rule[name]}-{rule[interval]}-{rule[key]}", label
    elif rule[type_key] == "value":
        return "value", None
    return "", None


def get_change(previous: float, current: float) -> float:
    if current == previous:
        return 0.0
    try:
        return (abs(current - previous) / previous) * 100.0
    except ZeroDivisionError:
        return 0.0


def _num(value: object) -> float | None:
    """Coerce a rule-side or data-side value to float; None if not numeric."""
    try:
        return float(value)  # ty: ignore[invalid-argument-type]
    except (TypeError, ValueError):
        return None


def evaluate(rules: list[bool], operators: list[str]) -> bool:
    rule_strs: list[str] = ["True" if rule else "False" for rule in rules]

    expression: list[str | None] = [None] * (len(rule_strs) + len(operators))
    expression[::2] = rule_strs
    expression[1::2] = operators

    joined = " ".join(str(part) for part in expression)

    # The operators are client-supplied strings ("and"/"or"/...); eval yields
    # a bool for any well-formed expression, so the result is bool by contract.
    return cast(bool, eval(joined))


def rules_evaluate(
    rules: list[Rule],
    operators: list[str],
    indicators: IndicatorCatalog,
    lastDataPoint: dict[str, object],
) -> tuple[bool, dict[str, float]]:

    rules_evaluated = []
    data_values = {}

    for rule in rules:
        k1, l1 = get_key(indicators, "1", rule)
        k2, l2 = get_key(indicators, "2", rule)

        if k1 not in ["value"] and k1 not in lastDataPoint:
            logging.info(f"do not have data {k1}; has keys {lastDataPoint.keys()}")
            return (False, {})
        if k2 not in ["value"] and k2 not in lastDataPoint:
            logging.info(f"do not have data {k2}; has keys {lastDataPoint.keys()}")
            return (False, {})

        if k1 == "value":
            v1 = _num(rule["value1"])
        else:
            v1 = _num(lastDataPoint[k1])

        if k2 == "value":
            v2 = _num(rule["value2"])
        else:
            v2 = _num(lastDataPoint[k2])

        # A non-numeric side value is a clean non-match, never a raise that
        # would abort the surrounding scan.
        if v1 is None or v2 is None:
            logging.info(
                f"skip rule: non-numeric value ({v1!r} / {v2!r}) for "
                f"{l1!r} / {l2!r}"
            )
            return (False, {})

        if l1 is not None:
            data_values[l1] = v1
        if l2 is not None:
            data_values[l2] = v2

        if rule["comparator"] == "<":
            rules_evaluated.append(v1 < v2)
        elif rule["comparator"] == ">":
            rules_evaluated.append(v1 > v2)
        elif rule["comparator"] == "near":
            percent = float(rule["near"])
            rules_evaluated.append(get_change(v1, v2) < percent)

    result = evaluate(rules_evaluated, operators)

    return result, data_values
