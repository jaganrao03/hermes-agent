from copy import deepcopy

import pytest

from cron.bot_chat_receipts import reconcile_bot_chat_badges


@pytest.mark.parametrize('race', [False, True])
def test_only_exact_settled_receipts_clear_badges_without_resending(tmp_path, monkeypatch, race):
    from bots import live_delivery
    from cron import jobs

    monkeypatch.setenv('HERMES_HOME', str(tmp_path))
    settled = {'status': 'queued', 'delivery_id': 'a' * 32}
    pending = {'status': 'claimed', 'delivery_id': 'b' * 32}
    job = dict(id='one', last_status='delivery_queued', last_run_at='one',
               last_delivery_queued={'bot-chat:(own)': settled, 'bot-chat:deals': pending},
               last_delivery_error='Separate Telegram delivery failed')
    saved = deepcopy(job)
    monkeypatch.setattr(jobs, 'load_jobs', lambda: [job])
    if race:
        saved['last_run_at'] = 'two'
    monkeypatch.setattr(jobs, '_with_job', lambda _id, fn: fn([saved], 0, saved))
    writes = []
    monkeypatch.setattr(jobs, 'save_jobs', lambda payload: writes.append(deepcopy(payload)))
    monkeypatch.setattr(live_delivery, 'read_delivery_result', lambda home, key: dict(
        status='settled' if key == settled['delivery_id'] else 'claimed',
        profile_home=str(home), delivery_id=key, admission_id='committed'))
    monkeypatch.setattr(live_delivery, 'deliver_to_live_owner', lambda *_a, **_k: pytest.fail('resent'))
    reconcile_bot_chat_badges()
    if race:
        assert not writes
    else:
        assert len(writes) == 1 and saved['last_delivery_queued'] == {'bot-chat:deals': pending}
        assert saved['last_status'] == 'delivery_queued'
        assert saved['last_delivery_error'] == job['last_delivery_error']



def test_last_settled_bot_badge_preserves_sibling_failure(tmp_path, monkeypatch):
    from bots import live_delivery
    from cron import jobs

    monkeypatch.setenv('HERMES_HOME', str(tmp_path))
    key = 'a' * 32
    job = dict(id='one', last_status='delivery_queued', last_run_at='one',
               last_delivery_queued={'bot-chat:(own)': {'status': 'queued', 'delivery_id': key}},
               last_delivery_error='Telegram delivery failed')
    saved = deepcopy(job)
    monkeypatch.setattr(jobs, 'load_jobs', lambda: [job])
    monkeypatch.setattr(jobs, '_with_job', lambda _id, fn: fn([saved], 0, saved))
    writes = []
    monkeypatch.setattr(jobs, 'save_jobs', lambda payload: writes.append(deepcopy(payload)))
    receipt = dict(status='settled', profile_home=str(tmp_path), delivery_id=key, admission_id='committed')
    monkeypatch.setattr(live_delivery, 'read_delivery_result', lambda *_: receipt)
    receipt['profile_home'] = str(tmp_path / 'wrong-profile')
    reconcile_bot_chat_badges()
    assert not writes
    receipt['profile_home'] = str(tmp_path)
    reconcile_bot_chat_badges()
    assert len(writes) == 1 and saved['last_status'] == 'delivery_failed'
    assert saved['last_delivery_queued'] is None
    assert saved['last_delivery_error'] == job['last_delivery_error']


def test_parked_mirror_keeps_note_mode_when_the_owner_comes_back(tmp_path, monkeypatch):
    from bots import live_delivery
    from cron import bot_chat_legacy, scheduler_delivery

    import sqlite3
    from contextlib import closing

    monkeypatch.setenv('HERMES_HOME', str(tmp_path))
    with closing(sqlite3.connect(tmp_path / 'state.db')) as db:
        db.execute('CREATE TABLE fixture (id INTEGER PRIMARY KEY)')
    def offline(_home):
        raise ValueError('owner down')

    monkeypatch.setattr(live_delivery, 'find_canonical_live_owner', offline)
    job = dict(id='one', deliver='telegram:-1001234:25,bot-chat', execution_id='one-run')
    scheduler_delivery._deliver_to_bot_chat(job, 'TEST_OUTPUT', '', display_only=True)
    badge = job['_bot_chat_delivery_receipts']['bot-chat:(own)']
    assert badge['status'] == 'queued'
    sends = []
    monkeypatch.setattr(live_delivery, 'find_canonical_live_owner', lambda _home: {'ready': True})
    def send(home, owner, text, **kwargs):
        sends.append((home, text, kwargs))
        return {'status': 'settled'}

    monkeypatch.setattr(live_delivery, 'deliver_to_live_owner', send)
    bot_chat_legacy.drain_legacy_pending()
    bot_chat_legacy.drain_legacy_pending()
    assert sends == [(tmp_path, 'Scheduled report\n\nTEST_OUTPUT',
                      {'notification_category': 'result', 'display_only': True,
                       'delivery_id': badge['delivery_id']})]
