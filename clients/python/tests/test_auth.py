"""Tests for the Python identity client (auth.py).

Covers the protocol surface only: PKCE shape, request construction, token
parsing and HS256 verification. The hub's own behaviour is covered by the
TypeScript suite.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import time
import urllib.parse

import pytest

from model_hub_client.auth import (
    SsoClient,
    UserAuthError,
    create_pkce_pair,
    verify_user_token,
)


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _fake_response(payload: dict, status: int = 200):
    body = json.dumps(payload).encode("utf-8")

    class _Resp(io.BytesIO):
        def __init__(self) -> None:
            super().__init__(body)
            self.status = status

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self.close()
            return False

    return _Resp()


def test_pkce_challenge_is_sha256_of_verifier() -> None:
    pair = create_pkce_pair()
    assert 43 <= len(pair.verifier) <= 128
    expected = _b64(hashlib.sha256(pair.verifier.encode("ascii")).digest())
    assert pair.challenge == expected


def test_pkce_pairs_are_unique() -> None:
    assert create_pkce_pair().verifier != create_pkce_pair().verifier


def test_authorize_url_carries_pkce_and_state() -> None:
    client = SsoClient(
        hub_url="http://hub.test/",
        project_token="tok",
        self_slug="loom",
        redirect_uri="http://127.0.0.1:8000/auth/model-hub/callback",
    )
    url = client.authorize_url("state-1", code_challenge="challenge-1")
    parsed = urllib.parse.urlparse(url)
    params = urllib.parse.parse_qs(parsed.query)
    assert parsed.path == "/auth/authorize"
    assert params["client_id"] == ["loom"]
    assert params["state"] == ["state-1"]
    assert params["code_challenge"] == ["challenge-1"]
    assert params["code_challenge_method"] == ["S256"]


def test_exchange_code_parses_tokens() -> None:
    seen: dict[str, object] = {}

    def opener(req):
        seen["url"] = req.full_url
        seen["headers"] = dict(req.headers)
        seen["body"] = json.loads(req.data.decode("utf-8"))
        return _fake_response(
            {
                "access_token": "at",
                "refresh_token": "rt",
                "expires_in": 900,
                "user": {"id": "usr_1", "email": "a@b.c"},
                "org": {"id": "org_1", "kind": "personal"},
            }
        )

    client = SsoClient(
        hub_url="http://hub.test",
        project_token="tok",
        self_slug="loom",
        redirect_uri="http://127.0.0.1:8000/cb",
        opener=opener,
    )
    tokens = client.exchange_code("code-1", "verifier-1")
    assert tokens.access_token == "at"
    assert tokens.user["email"] == "a@b.c"
    assert seen["url"] == "http://hub.test/pub/v1/auth/token"
    assert seen["body"]["code_verifier"] == "verifier-1"
    # The project token is the OAuth client secret.
    assert seen["headers"]["Authorization"] == "Bearer tok"


def test_exchange_code_raises_with_hub_error_code() -> None:
    def opener(_req):
        return _fake_response({"error": {"code": "invalid_grant"}}, status=400)

    client = SsoClient(
        hub_url="http://hub.test",
        project_token="tok",
        self_slug="loom",
        redirect_uri="http://127.0.0.1:8000/cb",
        opener=opener,
    )
    with pytest.raises(UserAuthError) as err:
        client.exchange_code("bad")
    assert err.value.code == "invalid_grant"
    assert err.value.status == 400


def _sign(claims: dict, key: str) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64(json.dumps(claims).encode())
    signing_input = f"{header}.{payload}".encode("ascii")
    signature = _b64(hmac.new(key.encode(), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{signature}"


def test_verify_user_token_accepts_valid_hs256() -> None:
    claims = {"iss": "model-hub", "sub": "usr_1", "exp": int(time.time()) + 60}
    token = _sign(claims, "secret")
    assert verify_user_token(token, "secret")["sub"] == "usr_1"


def test_verify_user_token_rejects_bad_signature() -> None:
    claims = {"iss": "model-hub", "sub": "usr_1", "exp": int(time.time()) + 60}
    token = _sign(claims, "secret")
    with pytest.raises(UserAuthError):
        verify_user_token(token, "other")


def test_verify_user_token_rejects_expired() -> None:
    claims = {"iss": "model-hub", "sub": "usr_1", "exp": int(time.time()) - 1}
    with pytest.raises(UserAuthError) as err:
        verify_user_token(_sign(claims, "secret"), "secret")
    assert err.value.code == "token_expired"


def test_verify_user_token_rejects_wrong_issuer() -> None:
    claims = {"iss": "someone-else", "sub": "usr_1", "exp": int(time.time()) + 60}
    with pytest.raises(UserAuthError):
        verify_user_token(_sign(claims, "secret"), "secret")
