"""Security scan 3 (10 December 2026): V-01 tokens signed with ES256, V-03 validation errors never echo what was sent.
V-02 (no 'unsafe-inline' styles) is in the Caddyfile; see docs/security.md."""
import base64
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa

from app.core.config import Settings
from app.security import jwt_keys
from tests.conftest import as_, login

ME = "/api/v1/auth/me"
FAKE_TOKEN = "FAKE.TOKEN.made-up-for-this-test"


# ---------------------------------------------------------------- V-03
async def test_a_body_that_is_not_json_is_not_echoed_back(client):
    raw = f"POST /api/v1/auth/logout HTTP/1.1\r\nAuthorization: Bearer {FAKE_TOKEN}\r\n\r\n"
    for content_type in ("text/plain", "application/json"):
        r = await client.post("/api/v1/auth/logout", content=raw, headers={"Content-Type": content_type})
        assert r.status_code == 422
        assert FAKE_TOKEN not in r.text and "Authorization" not in r.text
        assert all(set(e) <= {"type", "loc", "msg"} and e["msg"] for e in r.json()["detail"])


async def test_a_wrong_field_names_the_field_but_not_its_value(client):
    r = await client.post("/api/v1/auth/logout", json={"refresh_token": {"made-up": "SHOULD-NOT-COME-BACK"}})
    assert r.status_code == 422
    assert "SHOULD-NOT-COME-BACK" not in r.text
    assert r.json()["detail"][0]["loc"] == ["body", "refresh_token"]


# ---------------------------------------------------------------- V-01
async def test_access_tokens_and_tickets_are_es256(client, tenant_a):
    tok = await login(client, tenant_a["bm1_email"], key="bm1")
    assert jwt.get_unverified_header(tok["access_token"])["alg"] == "ES256"
    ticket = (await client.post("/api/v1/events/ticket", headers=await as_(client, tenant_a, "bm1"))).json()["ticket"]
    assert jwt.get_unverified_header(ticket)["alg"] == "ES256"


async def test_tokens_not_signed_with_our_es256_key_are_refused(client, tenant_a):
    tok = await login(client, tenant_a["bm1_email"], key="bm1")
    claims = jwt.decode(tok["access_token"], options={"verify_signature": False})
    claims["exp"] = datetime.now(timezone.utc) + timedelta(minutes=5)
    forged = [
        jwt.encode(claims, "any-shared-secret-at-least-32-bytes-long", algorithm="HS256"),  # the old scheme
        jwt.encode(claims, ec.generate_private_key(ec.SECP256R1()), algorithm="ES256"),  # someone else's key
        jwt.encode(claims, None, algorithm="none"),
    ]
    for token in forged:
        assert (await client.get(ME, headers={"Authorization": f"Bearer {token}"})).status_code == 401
    assert (await client.get(ME, headers={"Authorization": f"Bearer {tok['access_token']}"})).status_code == 200


def _pem(key) -> str:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption()).decode()


def test_production_needs_a_p256_private_key():
    base = dict(_env_file=None, app_env="production", file_url_secret="b" * 40, geocoder="none")
    with pytest.raises(ValueError, match="JWT_PRIVATE_KEY"):
        Settings(**base)
    with pytest.raises(ValueError, match="JWT_PRIVATE_KEY"):
        Settings(**base, jwt_private_key="not a key")
    rsa_key = base64.b64encode(_pem(rsa.generate_private_key(public_exponent=65537, key_size=2048)).encode()).decode()
    with pytest.raises(ValueError, match="P-256"):
        Settings(**base, jwt_private_key=rsa_key)
    with pytest.raises(ValueError, match="P-256"):
        Settings(**base, jwt_private_key=base64.b64encode(_pem(ec.generate_private_key(ec.SECP384R1())).encode()).decode())
    Settings(**base, jwt_private_key=jwt_keys.new_private_key())  # what the docs' command makes
    Settings(**base, jwt_private_key=_pem(ec.generate_private_key(ec.SECP256R1())).replace("\n", "\\n"))  # PEM, \n


def test_the_key_signs_and_only_its_public_half_verifies():
    key = jwt_keys.parse_private_key(jwt_keys.new_private_key())
    token = jwt.encode({"sub": "x"}, key, algorithm="ES256")
    assert jwt.decode(token, key.public_key(), algorithms=["ES256"])["sub"] == "x"
    with pytest.raises(jwt.PyJWTError):
        jwt.decode(token, ec.generate_private_key(ec.SECP256R1()).public_key(), algorithms=["ES256"])
