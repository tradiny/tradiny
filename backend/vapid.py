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

"""VAPID key handling, inlined so the backend does not depend on py-vapid.

Only the pieces Tradiny actually uses are implemented here:
  - generating / loading the P-256 private key (PEM on disk),
  - exporting the uncompressed public key as a base64url string for the
    browser PushManager (``get()``),
  - signing the VAPID JWT assertion used to authenticate Web Push requests
    (``sign()``).

The JWT format follows RFC 8152 / the Web Push protocol: an ES256-signed JWS
with the header ``{"typ":"JWT","alg":"ES256"}`` and a signature in the raw
(r||s, 64-byte) JOSE format rather than ASN.1/DER.
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import time
from typing import Any, cast

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils

from config import Config

from utils import resource_path

_private_key: ec.EllipticCurvePrivateKey | None = None


def _b64url_encode(data: bytes) -> str:
    """Base64url-encode *data* without padding (JOSE style)."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: bytes | str) -> bytes:
    """Decode a base64url string, re-adding padding as needed."""
    if isinstance(data, str):
        data = data.encode("ascii")
    padding = b"=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def _num_to_bytes(n: int, length: int) -> bytes:
    """Big-endian byte representation of an integer, zero-padded to *length*."""
    return n.to_bytes(length, "big")


def generate() -> ec.EllipticCurvePrivateKey:
    """Generate (or load) the VAPID private key and keep it in memory."""
    global _private_key

    private_key_path = get_private_key_path()
    if not os.path.isfile(private_key_path):
        private_key = ec.generate_private_key(ec.SECP256R1())
        pem = private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        with open(private_key_path, "wb") as f:
            f.write(pem)
        _private_key = private_key
        logging.info("New VAPID keys generated and saved.")
    else:
        _private_key = load_private_key_from_file(private_key_path)
        logging.info("VAPID keys loaded.")

    return _private_key


def get_vapid() -> ec.EllipticCurvePrivateKey | None:
    """Return the in-memory private key (kept for backwards compatibility)."""
    return _private_key


def get_private_key_path() -> str:
    return str(resource_path(Config.VAPID_KEY_PATH))


def save_private_key_to_file(private_key_string: str, file_path: str) -> None:
    with open(file_path, "w") as f:
        f.write(private_key_string)


def load_private_key_from_file(private_key_path: str) -> ec.EllipticCurvePrivateKey:
    with open(private_key_path, "rb") as f:
        pem = f.read()
    # load_pem_private_key returns a union of all key types; the VAPID file is
    # always a P-256 key (generate() writes it), so cast at this single point.
    return cast(ec.EllipticCurvePrivateKey, serialization.load_pem_private_key(pem, password=None))


def get_private_key() -> ec.EllipticCurvePrivateKey:
    if _private_key is not None:
        return _private_key
    private_key_path = get_private_key_path()
    if os.path.isfile(private_key_path):
        return load_private_key_from_file(private_key_path)
    raise FileNotFoundError("No VAPID keys found. Run generate() first.")


def get_public_key() -> bytes:
    """Return the public key as a PEM string (kept for backwards compat)."""
    return get_private_key().public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )


def _public_key_uncompressed(private_key: ec.EllipticCurvePrivateKey) -> bytes:
    """Return the 65-byte uncompressed P-256 public key point (0x04 || X || Y)."""
    public_key = private_key.public_key()
    return public_key.public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )


def get() -> dict[str, str]:
    """Return {"publicKey": <base64url uncompressed P-256 point>} for the browser."""
    uncompressed = _public_key_uncompressed(get_private_key())
    return {"publicKey": _b64url_encode(uncompressed)}


def sign(
    claims: dict[str, str | int],
    private_key: ec.EllipticCurvePrivateKey | None = None,
) -> dict[str, str]:
    """Sign VAPID claims and return the auth headers for a Web Push request.

    Returns a dict with the ``Authorization`` and ``Crypto-Key`` headers, matching
    what a Web Push service expects for VAPID authentication.
    """
    if private_key is None:
        private_key = get_private_key()

    # The audience must be present for a valid assertion.
    claims = dict(claims)
    exp = claims.get("exp")
    if exp is None or int(exp) < int(time.time()):
        claims["exp"] = int(time.time()) + (12 * 60 * 60)

    header = _b64url_encode(b'{"typ":"JWT","alg":"ES256"}')
    # Chrome requires the claims to be sorted; py_vapid sorted them too.
    payload = _b64url_encode(
        json.dumps(claims, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    token = f"{header}.{payload}"

    der_signature = private_key.sign(token.encode("utf-8"), ec.ECDSA(hashes.SHA256()))
    r, s = utils.decode_dss_signature(der_signature)
    signature = _b64url_encode(_num_to_bytes(r, 32) + _num_to_bytes(s, 32))
    token = f"{token}.{signature}"

    public_key = _b64url_encode(_public_key_uncompressed(private_key))

    return {
        "Authorization": f"vapid t={token}, k={public_key}",
        "Crypto-Key": f"p256ecdsa={public_key}",
    }
