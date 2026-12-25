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

"""In-house Web Push sender (RFC 8291 payload encryption + VAPID auth).

Replaces the ``pywebpush`` dependency so the backend does not pull in its
transitive ``requests`` / ``py-vapid`` / ``aiohttp`` stack. Payload encryption
uses ``http_ece`` (aes128gcm) and the HTTP transport uses ``httpx2``.
"""

from __future__ import annotations

import base64
import json
import logging
from collections.abc import Coroutine
from typing import Any, TypeVar, cast
from urllib.parse import urlparse

import http_ece
import httpx2
from cryptography.hazmat.primitives.asymmetric import ec

import vapid
from app_types import PushSubscription

T = TypeVar("T")


def _repad(data: bytes) -> bytes:
    """Add base64 padding to a byte string if required."""
    return data + b"=" * (-len(data) % 4)


def _decode_key(value: str | bytes) -> bytes:
    if isinstance(value, bytes):
        return value
    return base64.urlsafe_b64decode(_repad(value.encode("utf-8")))


def encrypt_payload(subscription: PushSubscription, data: str | bytes) -> bytes:
    """Encrypt *data* for the subscription using aes128gcm (RFC 8188).

    Returns the encrypted body bytes. Raises ValueError if the subscription is
    missing the keys Web Push requires.
    """
    keys = subscription.get("keys")
    p256dh = keys.get("p256dh") if keys is not None else None
    auth = keys.get("auth") if keys is not None else None
    if p256dh is None or auth is None:
        raise ValueError("subscription missing p256dh/auth keys")

    receiver_key = _decode_key(p256dh)
    if len(receiver_key) != 65 or receiver_key[0] != 0x04:
        raise ValueError("invalid p256dh key")
    auth_secret = _decode_key(auth)

    if isinstance(data, str):
        data = data.encode("utf-8")

    # An ephemeral P-256 key is generated per message (as pywebpush did); the
    # sender's public key is embedded in the aes128gcm header so the receiver
    # can complete the ECDH. http_ece then performs HKDF + AES-128-GCM.
    server_key = ec.generate_private_key(ec.SECP256R1())
    # http_ece.encrypt is untyped (Unknown return); it always returns bytes.
    return cast(bytes, http_ece.encrypt(
        data,
        private_key=server_key,
        dh=receiver_key,
        auth_secret=auth_secret,
        version="aes128gcm",
    ))


async def send_async(subscription: PushSubscription, message: str, timeout: float = 30.0) -> int | None:
    """Encrypt and POST a Web Push message. Returns the HTTP status code."""
    if not subscription:
        return None

    endpoint = subscription.get("endpoint")
    if endpoint is None or endpoint == "":
        return None

    body = encrypt_payload(subscription, message)

    parsed_url = urlparse(endpoint)
    aud = f"{parsed_url.scheme}://{parsed_url.netloc}"
    claims: dict[str, str | int] = {"sub": "mailto:michal@tradiny.com", "aud": aud}

    headers = {
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        "TTL": "0",
    }
    headers.update(vapid.sign(claims))

    async with httpx2.AsyncClient(timeout=httpx2.Timeout(timeout)) as client:
        response = await client.post(endpoint, content=body, headers=headers)

    return response.status_code


def send_notification(subscription: PushSubscription | None, message: str) -> None:
    if subscription is None:
        return

    data = {"notification": {"title": message}}
    payload = json.dumps(data)

    try:
        logging.info(f"sending: {payload}")
        status = _run(send_async(subscription, payload))
        logging.info(f"Push notification sent (status {status}).")
    except Exception as ex:
        logging.error(f"Unable to send the notification: {ex}")


def _run(coro: Coroutine[Any, Any, T]) -> T:  # no-any: Coroutine needs a type parameter for the awaited result; T covers it
    """Run a coroutine to completion from synchronous code."""
    import asyncio

    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None

    if loop is not None and loop.is_running():
        # Already on an event loop thread; run it in a dedicated loop instead.
        return asyncio.run(coro)
    return asyncio.run(coro)
