"""The Alerts lane is created as route-less desktop history; the gateway adopts it on first open.

A cron lane row used to be written as ``source='local'`` with a chat route but no local receipt.
Restore refuses that shape (``receipt refused``) and never falls back to adoption, so the Alerts
inbox could not be opened at all. ``ensure_session`` now writes a route-less ``desktop`` row; this
pins the gateway side: the first ``session.resume`` adopts it, mints the receipt, and it stays
writable.
"""
from typing import Any

import pytest

from hermes_state_local import local_receipt

from tests.gateway.test_legacy_client_label_adoption import _owner


@pytest.mark.asyncio
async def test_route_less_alerts_row_is_adopted_on_first_open(tmp_path, monkeypatch):
    store, desktop = await _owner(tmp_path, monkeypatch, {'gui': []})
    db: Any = store._db
    sid = 'local-alerts-regression'
    db.create_session(sid, source='desktop', model='m', cwd=str(tmp_path), user_id=None)
    db.set_session_title(sid, 'Alerts')
    db.append_message(sid, role='assistant', content='**Dec 08 · disk-space-watch** low disk')

    row = db.get_session(sid)
    assert (row['source'], row['session_key'], row['chat_id']) == ('desktop', None, None)

    resumed = await desktop.dispatch({'id': 1, 'method': 'session.resume',
                                      'params': {'session_id': sid}})
    assert resumed.get('result', {}).get('session_id') == sid, resumed
    assert [m['content'] for m in resumed['result']['messages']] == [
        '**Dec 08 · disk-space-watch** low disk']

    receipt = local_receipt(db, sid)
    assert receipt and receipt['policy'], 'first open must mint the local receipt'
    sent = await desktop.dispatch({'id': 2, 'method': 'prompt.submit',
                                   'params': {'session_id': sid, 'text': 'go on',
                                              'submission_id': 'alerts-first-open'}})
    assert 'error' not in sent, sent
