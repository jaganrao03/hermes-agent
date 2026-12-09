from fastapi import FastAPI
from fastapi.testclient import TestClient

from hermes_cli.web_routers import webapp
from hermes_cli.web_routers.webapp import router


def test_webapp_build_reports_current_entry_without_caching(tmp_path):
    app = FastAPI()
    app.state.web_dist = tmp_path
    app.include_router(router)
    client = TestClient(app)

    missing = client.get('/api/webapp/build')
    assert missing.json() == {'asset': None}
    assert missing.headers['cache-control'] == 'no-store'

    for entry in ('index-first.js', 'index-second.js'):
        (tmp_path / 'index.html').write_text(
            f'<script type="module" crossorigin src="./assets/{entry}"></script>', encoding='utf-8'
        )
        response = client.get('/api/webapp/build')
        assert response.status_code == 200
        assert response.json() == {'asset': entry}
        assert response.headers['cache-control'] == 'no-store'


def test_webapp_build_uses_canonical_install_root_without_state(tmp_path, monkeypatch):
    app = FastAPI()
    app.include_router(router)
    assets = tmp_path / 'built'
    assets.mkdir()
    (assets / 'index.html').write_text('<script type="module" src="/assets/index-test.js"></script>')
    monkeypatch.setattr(webapp, 'project_root_str', lambda: str(tmp_path))

    def resolve_dist(root):
        assert root == tmp_path
        return assets

    monkeypatch.setattr(webapp, 'webapp_dist_dir', resolve_dist)
    assert TestClient(app).get('/api/webapp/build').json() == {'asset': 'index-test.js'}
