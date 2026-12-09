"""model-hub identity client (authorization code + PKCE).

Mirror of the TypeScript `@bayjf/model-kit/auth` subpath, kept dependency-free
so a Python product can adopt unified sign-in without pulling in a JWT library.

The hub only proves *who* the user is; session storage stays the product's
decision. Use `verify_user_token` on bearer tokens, or mint your own session
from `whoami`.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable


class UserAuthError(Exception):
    """Raised when the hub rejects a user-identity operation."""

    def __init__(self, code: str, message: str, status: int) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass(frozen=True)
class PkcePair:
    verifier: str
    challenge: str


def create_pkce_pair() -> PkcePair:
    """S256 PKCE pair. One per login attempt; never reuse a verifier."""
    verifier = base64.urlsafe_b64encode(os.urandom(32)).rstrip(b"=").decode("ascii")
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return PkcePair(verifier=verifier, challenge=challenge)


@dataclass
class SsoTokenSet:
    access_token: str
    refresh_token: str
    expires_in: int
    user: dict[str, Any]
    org: dict[str, Any]


def _to_token_set(raw: dict[str, Any]) -> SsoTokenSet:
    return SsoTokenSet(
        access_token=raw["access_token"],
        refresh_token=raw["refresh_token"],
        expires_in=int(raw["expires_in"]),
        user=raw.get("user") or {},
        org=raw.get("org") or {},
    )


class SsoClient:
    """Protocol wrapper; how the user signs in is the caller's decision."""

    def __init__(
        self,
        hub_url: str,
        project_token: str,
        self_slug: str,
        redirect_uri: str,
        opener: Callable[[urllib.request.Request], Any] | None = None,
        timeout: float = 15.0,
    ) -> None:
        self.hub_url = hub_url.rstrip("/")
        self.project_token = project_token
        self.self_slug = self_slug
        self.redirect_uri = redirect_uri
        self.timeout = timeout
        self._opener = opener

    def _call(self, path: str, body: dict[str, Any] | None, token: str | None, method: str = "POST") -> tuple[int, Any]:
        headers = {}
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(f"{self.hub_url}{path}", data=data, headers=headers, method=method)
        opener = self._opener or (lambda r: urllib.request.urlopen(r, timeout=self.timeout))
        try:
            with opener(req) as resp:  # type: ignore[attr-defined]
                status = getattr(resp, "status", 200)
                raw = resp.read()
        except urllib.error.HTTPError as err:  # type: ignore[attr-defined]
            status = err.code
            raw = err.read()
        try:
            parsed = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            parsed = None
        return status, parsed

    def authorize_url(self, state: str, code_challenge: str | None = None, scope: list[str] | None = None) -> str:
        params = {
            "client_id": self.self_slug,
            "redirect_uri": self.redirect_uri,
            "state": state,
        }
        if code_challenge:
            params["code_challenge"] = code_challenge
            params["code_challenge_method"] = "S256"
        if scope:
            params["scope"] = " ".join(scope)
        return f"{self.hub_url}/auth/authorize?{urllib.parse.urlencode(params)}"

    def exchange_code(self, code: str, verifier: str | None = None) -> SsoTokenSet:
        body = {"code": code, "redirect_uri": self.redirect_uri}
        if verifier:
            body["code_verifier"] = verifier
        status, payload = self._call("/pub/v1/auth/token", body, self.project_token)
        if status != 200 or not isinstance(payload, dict):
            code_name = (payload or {}).get("error", {}).get("code", "code_exchange_failed")
            raise UserAuthError(code_name, "code exchange failed", status)
        return _to_token_set(payload)

    def refresh(self, refresh_token: str) -> SsoTokenSet:
        status, payload = self._call("/pub/v1/auth/refresh", {"refresh_token": refresh_token}, None)
        if status != 200 or not isinstance(payload, dict):
            raise UserAuthError("refresh_failed", "refresh failed", status)
        return _to_token_set(payload)

    def logout(self, refresh_token: str) -> None:
        status, _ = self._call("/pub/v1/auth/logout", {"refresh_token": refresh_token}, None)
        if status not in (200, 204):
            raise UserAuthError("logout_failed", "logout failed", status)

    def whoami(self, access_token: str) -> dict[str, Any]:
        status, payload = self._call("/pub/v1/whoami", None, access_token, method="GET")
        if status != 200 or not isinstance(payload, dict):
            raise UserAuthError("whoami_failed", "whoami failed", status)
        return payload


def _b64url_decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(value + padding)


def verify_user_token(token: str, key: str) -> dict[str, Any]:
    """Verify an HS256 user JWT issued by the hub and return its claims.

    Raises `UserAuthError` on a bad signature, wrong issuer, or expiry so a
    caller cannot accidentally treat an unverified token as an identity.
    """
    parts = token.split(".")
    if len(parts) != 3:
        raise UserAuthError("invalid_token", "malformed token", 401)
    header_b64, payload_b64, signature_b64 = parts
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected = hmac.new(key.encode("utf-8"), signing_input, hashlib.sha256).digest()
    try:
        actual = _b64url_decode(signature_b64)
        if not hmac.compare_digest(actual, expected):
            raise UserAuthError("invalid_token", "bad signature", 401)
        claims = json.loads(_b64url_decode(payload_b64))
    except (ValueError, json.JSONDecodeError) as err:
        raise UserAuthError("invalid_token", "unreadable token", 401) from err
    if claims.get("iss") != "model-hub":
        raise UserAuthError("invalid_token", "wrong issuer", 401)
    exp = claims.get("exp")
    if not isinstance(exp, int) or exp <= int(time.time()):
        raise UserAuthError("token_expired", "token expired", 401)
    return claims
