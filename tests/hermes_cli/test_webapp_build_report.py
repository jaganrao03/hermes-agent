"""``GET /api/webapp/build``: which bundle the server serves, and what the client reports.

A phone keeps the installed Webapp tab backgrounded across a rebuild and then runs the
bundle it loaded hours earlier, so a shipped fix looks inert on the device while the same
build behaves on a desktop. The route names the entry module the server serves *now* (the
client reloads when that differs from what it loaded) and turns the same poll into one log
line per caller and loaded bundle, which is the only view into a phone's rendering state.
"""
from __future__ import annotations

import logging
from pathlib import Path

import pytest
from fastapi import FastAPI
from starlette.testclient import TestClient

from hermes_cli.web_routers import webapp as webapp_routes

_INDEX = """<!doctype html><html><head>
<script type="module" crossorigin src="/webapp/assets/index-Dd70qvOH.js"></script>
</head><body></body></html>"""


def client_for(dist: Path) -> TestClient:
    dist.mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text(_INDEX, encoding="utf-8")
    app = FastAPI()
    app.include_router(webapp_routes.router)
    app.state.web_dist = dist

    return TestClient(app)


def test_names_the_entry_module_the_server_serves(tmp_path):
    with client_for(tmp_path / "dist-webapp") as client:
        response = client.get("/api/webapp/build")

    assert response.status_code == 200
    assert response.json() == {"asset": "index-Dd70qvOH.js"}
    assert response.headers["cache-control"] == "no-store"


def test_an_unbuilt_bundle_names_nothing(tmp_path):
    dist = tmp_path / "empty"
    dist.mkdir()
    app = FastAPI()
    app.include_router(webapp_routes.router)
    app.state.web_dist = dist

    with TestClient(app) as client:
        response = client.get("/api/webapp/build")

    assert response.status_code == 200
    assert response.json() == {"asset": None}


def test_reports_a_stale_client_once_per_loaded_bundle(tmp_path, caplog):
    webapp_routes._REPORTED.clear()

    with client_for(tmp_path / "dist") as client, caplog.at_level(logging.INFO, logger="hermes_cli.web_server"):
        client.get("/api/webapp/build?loaded=index-OLD.js&vw=412&narrow=1&ov=sessions")
        client.get("/api/webapp/build?loaded=index-OLD.js&vw=412&narrow=1&ov=sessions")
        stale = [r.message for r in caplog.records if "webapp build report" in r.message]
        caplog.clear()
        client.get("/api/webapp/build?loaded=index-Dd70qvOH.js&vw=412&narrow=1")
        fresh = [r.message for r in caplog.records if "webapp build report" in r.message]

    assert len(stale) == 1, "the same stale report must not flood the log"
    assert "loaded=index-OLD.js" in stale[0]
    assert "serving=index-Dd70qvOH.js" in stale[0]
    assert "stale=True" in stale[0]
    assert "vw=412" in stale[0] and "narrow=1" in stale[0] and "overlays=sessions" in stale[0]
    assert len(fresh) == 1
    assert "stale=False" in fresh[0]


def test_a_plain_poll_is_not_a_report(tmp_path, caplog):
    webapp_routes._REPORTED.clear()

    with client_for(tmp_path / "dist") as client, caplog.at_level(logging.INFO, logger="hermes_cli.web_server"):
        client.get("/api/webapp/build")

    assert not [r for r in caplog.records if "webapp build report" in r.message]


@pytest.fixture(autouse=True)
def _reset_reports():
    webapp_routes._REPORTED.clear()
    yield
    webapp_routes._REPORTED.clear()
