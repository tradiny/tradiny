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

import ipaddress
import time
from collections import OrderedDict
from collections.abc import Iterable
from typing import Generic, TypeVar, override

_KT = TypeVar("_KT")
_VT = TypeVar("_VT")


class LimitedSizeDict(OrderedDict[_KT, _VT], Generic[_KT, _VT]):
    max_size: int

    def __init__(
        self,
        max_size: int,
        mapping: Iterable[tuple[_KT, _VT]] | dict[_KT, _VT] | None = None,
        **kwargs: object,
    ):
        self.max_size = max_size
        if mapping is None:
            super().__init__(**kwargs)
        else:
            super().__init__(mapping, **kwargs)

    @override
    def __setitem__(self, key: _KT, value: _VT) -> None:
        if key in self:
            del self[key]  # Remove existing item to update position
        elif len(self) >= self.max_size:
            self.popitem(last=False)  # Remove the oldest item
        super().__setitem__(key, value)


def clean_old_requests(obj: "LimitedSizeDict[str, list[float]]") -> None:
    current_time = time.time()
    cutoff_time = current_time - 3600  # 1 hour
    for ip in list(obj.keys()):
        # Remove requests older than 1 hour
        obj[ip] = [t for t in obj[ip] if t > cutoff_time]
        # Remove the IP entry if no recent requests
        if not obj[ip]:
            del obj[ip]


def register_request(obj: "LimitedSizeDict[str, list[float]]", ip: str) -> None:
    clean_old_requests(obj)
    # A first-time IP has no entry yet; setdefault creates it without evicting
    # anything, unlike __setitem__ which would pop the oldest entry at capacity.
    timestamps = obj.get(ip)
    if timestamps is None:
        timestamps = []
        obj[ip] = timestamps
    timestamps.append(time.time())


def is_request_allowed(
    maximum: str | int, obj: "LimitedSizeDict[str, list[float]]", ip: str
) -> bool:
    clean_old_requests(obj)
    return len(obj.get(ip, [])) < int(maximum)


def is_ip_address_whitelisted(client_ip: str, WHITELIST_IP: str) -> bool:
    if (
        client_ip == "127.0.0.1"
        or client_ip in WHITELIST_IP
        or is_client_ip_in_local_network(client_ip)
    ):
        return True
    else:
        return False


def is_client_ip_in_local_network(client_ip: str) -> bool:
    private_networks = [
        ipaddress.IPv4Network("10.0.0.0/8"),
        ipaddress.IPv4Network("172.16.0.0/12"),
        ipaddress.IPv4Network("192.168.0.0/16"),
    ]
    client_ip_address = ipaddress.IPv4Address(client_ip)

    # Check if the IP is in any of the private network ranges
    for private_network in private_networks:
        if client_ip_address in private_network:
            return True
    return False
