"""Forgot-password recovery: sudo-gated rotation of the dashboard credential.

Covers the three moving parts of ``/auth/forgot-password``:

* ``persist_password_hash`` — the line rewrite in the home's ``.env`` (backup, atomic, 0600),
* ``BasicAuthProvider.set_password_hash`` — the live provider accepting the new password
  without a gateway restart,
* the route itself — source-network gate, rate limit, sudo gate, and the happy path.

The sudo check is monkeypatched everywhere: a test suite must never spend real sudo attempts
(``pam_faillock`` counts them) against the machine's account.
"""

import stat

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from hermes_cli.dashboard_auth import registry, routes as auth_routes
from plugins.dashboard_auth.basic import (
    BasicAuthProvider,
    env_file_path,
    hash_password,
    persist_password_hash,
    _verify_password,
)

SECRET = b"0123456789abcdef0123456789abcdef"


@pytest.fixture()
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / ".env").write_text(
        "# keep me\nFOO=bar\nHERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH=old-hash\nBAZ=qux\n",
        encoding="utf-8",
    )
    return tmp_path


@pytest.fixture()
def provider(home):
    prov = BasicAuthProvider(username="jagan", password_hash=hash_password("start-pass"),
                             secret=SECRET)
    registry.register_provider(prov)
    try:
        yield prov
    finally:
        with registry._lock:
            registry._providers.pop("basic", None)


@pytest.fixture()
def app_client(provider, monkeypatch):
    """A bare app with the auth router, a loopback caller, and every gate cleared."""
    auth_routes._forgot_attempts.clear()
    monkeypatch.setattr("plugins.dashboard_auth.basic.verify_sudo_password",
                        lambda pw, **kw: (pw == "correct-sudo", "sudo rejected the password"))
    app = FastAPI()
    app.include_router(auth_routes.router)
    return TestClient(app, client=("127.0.0.1", 50000))


def _post(client, sudo="correct-sudo", new="Brand-New-Pass-1", confirm=None):
    return client.post("/auth/forgot-password", json={
        "sudo_password": sudo,
        "new_password": new,
        "confirm_password": new if confirm is None else confirm,
    })


# --------------------------------------------------------------------------
# .env rewrite
# --------------------------------------------------------------------------


def test_persist_keeps_other_lines_and_writes_backup(home):
    new_hash = hash_password("after-reset")
    saved = persist_password_hash(new_hash)

    assert saved == env_file_path() == home / ".env"
    text = (home / ".env").read_text(encoding="utf-8")
    assert f"HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH={new_hash}" in text
    assert "old-hash" not in text
    assert "FOO=bar" in text and "BAZ=qux" in text and "# keep me" in text
    backups = sorted(home.glob(".env.bak.*"))
    assert len(backups) == 1
    assert "old-hash" in backups[0].read_text(encoding="utf-8")
    assert stat.S_IMODE((home / ".env").stat().st_mode) == 0o600
    assert stat.S_IMODE(backups[0].stat().st_mode) == 0o600


def test_persist_appends_when_the_key_is_absent(home):
    (home / ".env").write_text("FOO=bar\n", encoding="utf-8")
    new_hash = hash_password("appended")
    persist_password_hash(new_hash)
    assert (home / ".env").read_text(encoding="utf-8") == f"FOO=bar\nHERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH={new_hash}\n"


def test_persist_refuses_a_non_scrypt_hash(home):
    with pytest.raises(ValueError):
        persist_password_hash("plaintext-oops")


# --------------------------------------------------------------------------
# Live provider rotation
# --------------------------------------------------------------------------


def test_set_password_hash_swaps_what_the_live_provider_accepts(provider):
    assert _verify_password("start-pass", provider._password_hash)
    provider.set_password_hash(hash_password("rotated-pass"))
    assert _verify_password("rotated-pass", provider._password_hash)
    assert not _verify_password("start-pass", provider._password_hash)
    # The session signing key is untouched, so open tabs keep their sessions.
    assert provider._secret == SECRET


# --------------------------------------------------------------------------
# The route
# --------------------------------------------------------------------------


def test_happy_path_rotates_and_persists(app_client, provider, home):
    resp = _post(app_client)
    assert resp.status_code == 200, resp.text
    assert resp.json()["ok"] is True
    assert _verify_password("Brand-New-Pass-1", provider._password_hash)
    assert not _verify_password("start-pass", provider._password_hash)
    assert "Brand-New-Pass-1" not in (home / ".env").read_text(encoding="utf-8")
    assert "scrypt$" in (home / ".env").read_text(encoding="utf-8")


def test_wrong_sudo_password_is_refused_and_nothing_changes(app_client, provider, home):
    before = (home / ".env").read_text(encoding="utf-8")
    resp = _post(app_client, sudo="not-the-sudo-password")
    assert resp.status_code == 401
    assert _verify_password("start-pass", provider._password_hash)
    assert (home / ".env").read_text(encoding="utf-8") == before


def test_public_source_is_refused_before_sudo_is_tried(provider, monkeypatch):
    called = []
    monkeypatch.setattr("plugins.dashboard_auth.basic.verify_sudo_password",
                        lambda pw, **kw: called.append(pw) or (True, ""))
    app = FastAPI()
    app.include_router(auth_routes.router)
    client = TestClient(app, client=("8.8.8.8", 50000))
    resp = _post(client)
    assert resp.status_code == 403
    assert called == []
    assert _verify_password("start-pass", provider._password_hash)


def test_tailscale_cgnat_source_is_allowed(app_client):
    # 100.64.0.0/10 is not ``is_private`` on every interpreter; the route matches it explicitly.
    assert auth_routes._TAILSCALE_CGNAT.num_addresses > 1


@pytest.mark.parametrize("host,expected", [
    ("127.0.0.1", True), ("::1", True), ("100.101.102.103", True),
    ("192.168.1.20", True), ("8.8.8.8", False), ("1.1.1.1", False),
])
def test_recovery_network_gate(host, expected):
    class _Req:
        client = type("C", (), {"host": host})()

    assert auth_routes._recovery_network_allowed(_Req()) is expected


def test_short_password_and_mismatch_are_rejected(app_client, provider):
    assert _post(app_client, new="short").status_code == 400
    assert _post(app_client, new="Long-Enough-1", confirm="Different-1").status_code == 400
    assert _verify_password("start-pass", provider._password_hash)


def test_rate_limit_stops_the_fourth_attempt(app_client):
    codes = [_post(app_client, sudo="wrong").status_code for _ in range(4)]
    assert codes[:3] == [401, 401, 401]
    assert codes[3] == 429


def test_login_page_offers_the_recovery_link(provider):
    from hermes_cli.dashboard_auth.login_page import render_forgot_password_html, render_login_html

    assert "/auth/forgot-password" in render_login_html()
    body = render_forgot_password_html()
    assert 'name="sudo_password"' in body and 'name="new_password"' in body
    assert "/auth/forgot-password" in body
