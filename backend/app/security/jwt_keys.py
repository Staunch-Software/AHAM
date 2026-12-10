"""The key that signs access tokens and live-update (SSE) tickets: ES256, i.e. ECDSA on the P-256 curve.

Only the server holds the private key. Tokens are checked with the public key, which cannot make new tokens, so a
leaked verifying key does not allow forging a sign-in. This replaced the shared HS256 secret (security scan 3, V-01).

Production: JWT_PRIVATE_KEY = the PEM private key, base64-encoded on one line (docs/deployment.md). Make one with
    openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 | base64 | tr -d '\\n'
or  python -m app.security.jwt_keys
Development and tests without a key: a new key is made when the server starts. Access tokens then stop working at
each restart and the apps renew them on their own with the refresh token (refresh tokens are not signed tokens but
random values whose hash is stored, so they are not affected by the signing key).
"""
import base64
import binascii
import logging
from functools import lru_cache

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.core.config import get_settings

ALGORITHM = "ES256"
log = logging.getLogger("fieldsync")


def parse_private_key(value: str) -> ec.EllipticCurvePrivateKey:
    """Reads JWT_PRIVATE_KEY: base64 of a PEM file (one line), or the PEM itself (newlines may be written as \\n)."""
    text = value.strip()
    if "-----BEGIN" in text:
        pem = text.replace("\\n", "\n").encode()
    else:
        try:
            pem = base64.b64decode("".join(text.split()), validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("JWT_PRIVATE_KEY must be a PEM private key, base64-encoded on one line") from None
    try:
        key = serialization.load_pem_private_key(pem, password=None)
    except (ValueError, TypeError):
        raise ValueError("JWT_PRIVATE_KEY is not a readable, unencrypted PEM private key") from None
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise ValueError("JWT_PRIVATE_KEY must be an EC P-256 (prime256v1) private key, as ES256 needs")
    return key


def new_private_key() -> str:
    """A new P-256 private key in the form JWT_PRIVATE_KEY takes (base64 of the PEM, one line)."""
    pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    return base64.b64encode(pem).decode()


@lru_cache
def _private_key() -> ec.EllipticCurvePrivateKey:
    configured = get_settings().jwt_private_key
    if configured:
        return parse_private_key(configured)
    log.warning("JWT_PRIVATE_KEY is not set: signing with a temporary key (development only)")
    return ec.generate_private_key(ec.SECP256R1())


@lru_cache
def _public_key() -> ec.EllipticCurvePublicKey:
    return _private_key().public_key()


def sign(claims: dict) -> str:
    return jwt.encode(claims, _private_key(), algorithm=ALGORITHM)


def verify(token: str) -> dict:
    """The token's claims if it was signed with our key and has not expired; jwt.PyJWTError otherwise. Only ES256
    is accepted, so an HS256 token (or one with alg "none") is refused whatever it was signed with."""
    return jwt.decode(token, _public_key(), algorithms=[ALGORITHM])


if __name__ == "__main__":
    print(new_private_key())
