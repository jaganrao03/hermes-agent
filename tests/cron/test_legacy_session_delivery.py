"""Previously configured Alerts/Digest routes use gateway-owned local notes."""
import pytest

from cron.scheduler_delivery import _deliver_result, _resolve_delivery_targets
from cron.scheduler_preflight import _preflight_check_delivery


@pytest.mark.parametrize(('lane', 'chat_id'), [
    ('alerts', 'local-8d0394c22b9f2d10c934837e35a55930becc7393846a2c26d052d860a28c1a3c'),
    ('digest', 'local-8b5916b6a8dbf9bef1818f53d40e0869582aa5157fb35a7e7a26184ced227f87'),
])
def test_saved_lane_resolves_to_its_existing_chat(lane, chat_id):
    job = {'id': 'probe', 'deliver': f'session:{lane}', 'no_agent': True}
    assert _preflight_check_delivery(job) is None
    skipped = []
    targets = _resolve_delivery_targets(job, skipped=skipped)
    assert not skipped
    assert [(t['platform'], t['chat_id']) for t in targets] == [('local', chat_id)]


def test_unknown_session_name_is_not_silently_accepted():
    job = {'id': 'probe', 'deliver': 'session:typo'}
    assert _preflight_check_delivery(job) is not None
    skipped = []
    assert not _resolve_delivery_targets(job, skipped=skipped)
    assert skipped


def test_failure_lane_is_admitted_as_a_diagnostic_note(monkeypatch):
    from gateway import session_cron
    from gateway import warning_notifications

    calls = []
    monkeypatch.setattr(warning_notifications, 'warning_notifications_enabled', lambda *_: True)
    monkeypatch.setattr(session_cron, 'deliver_to_named_session', lambda *a, **kw: calls.append((a, kw)))
    job = {'id': 'probe', 'execution_id': 'test-run', 'deliver': 'local',
           'failure_deliver': 'session:alerts', 'wrap_response': False}
    assert _deliver_result(job, 'explicit synthetic diagnostic', adapters={}, for_failure=True) is None
    assert len(calls) == 1
    (_, chat_id, text), kwargs = calls[0]
    assert chat_id == 'local-8d0394c22b9f2d10c934837e35a55930becc7393846a2c26d052d860a28c1a3c'
    assert text == 'explicit synthetic diagnostic'
    assert kwargs == {'request_id': '["probe", "test-run", "session:alerts", true]', 'diagnostic': True}
