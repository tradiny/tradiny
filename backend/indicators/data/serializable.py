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

import importlib
from typing import Any, cast, override


def fullname(o: object) -> str:
    klass = o.__class__
    module = klass.__module__
    if module == "builtins":
        return klass.__qualname__  # avoid outputs like 'builtins.str'
    return module + "." + klass.__qualname__


# The dict payload of an indicator instance: attribute-like keys ("klass_path",
# "name", ...) set via __setattr__ plus the calc output data. Values are
# indicator-specific, so the value type stays open.
SerializablePayload = dict[str, Any]  # no-any: pickled indicator instance payload; value types are indicator-specific


class Serializable(dict[str, Any]):  # no-any: base dict of an indicator instance; arbitrary indicator-specific values

    @override
    def __getstate__(self) -> dict[str, Any]:  # no-any: pickled instance state; arbitrary indicator attributes
        # Return a dictionary representing the object's state
        return self.__dict__

    def __setstate__(self, state: dict[str, Any]) -> None:  # no-any: unpickled instance state; arbitrary indicator attributes
        # Restore the object's state from the `state` dictionary
        self.__dict__.update(state)

    __getattr__ = dict.__getitem__
    __setattr__ = dict.__setitem__

    @staticmethod
    def deserialize(d: dict[str, Any]) -> Serializable:  # no-any: payload carries arbitrary indicator-specific keys
        bn = d["klass_path"].split(".")
        base_name = bn[-1]
        bn.pop()
        package = ".".join(bn)
        base = cast(type[Serializable], getattr(importlib.import_module(package), base_name))
        b = base()
        b.update(d)
        return b

    def serialize(self) -> dict[str, Any]:  # no-any: payload carries arbitrary indicator-specific keys
        d = dict(self)
        if "klass_path" not in d:
            klass_path = fullname(self)
            d["klass_path"] = klass_path
        return d
