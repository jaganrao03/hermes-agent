"""Cron notes exercise the real delivery parser, owner, admission ledger and transcript."""
import asyncio
from types import SimpleNamespace

import pytest

from tests.fixtures.storage_read import transcript_rows
from tests.gateway.test_session_end_delegations import _local, _record_turns


async def _local_with_consumer(tmp_path, monkeypatch):
    from gateway.session_authority import SessionAuthority

    schedule = SessionAuthority._schedule
    fixture = await _local(tmp_path, monkeypatch)
    monkeypatch.setattr(SessionAuthority, '_schedule', schedule)
    return fixture


def _seed_lane(authority, actor, monkeypatch, lane):
    from cron.legacy_session import CHAT_IDS
    from gateway.session_local import create_local_session
    from gateway.session_local_title import title_new_session

    ref = create_local_session(authority, actor, dict(request_id=lane, source='gui', toolsets=[]))
    title_new_session(authority, ref, lane.title())
    # The parser's real legacy IDs are asserted in test_legacy_session_delivery.py.
    monkeypatch.setitem(CHAT_IDS, f'session:{lane}', ref.session_id)
    return ref


@pytest.mark.asyncio
@pytest.mark.parametrize('lane', ['alerts', 'digest'])
async def test_named_lane_is_durable_and_no_turn(tmp_path, monkeypatch, lane):
    from cron import scheduler_delivery as delivery
    from cron.scheduler_preflight import _preflight_check_delivery
    from gateway.owner_identity import host_owner_subject
    from gateway.session_contract import SessionActor

    runner, authority, _, actor = await _local_with_consumer(tmp_path, monkeypatch)
    owner = SessionActor(host_owner_subject(), actor.profile_id, actor.capabilities, 'test')
    ref = _seed_lane(authority, owner, monkeypatch, lane)
    authority.sessions[ref.session_id].subscribers['viewer'] = owner
    # Alerts use the failure override; Digest is a normal result.
    job = {'id': 'test', 'name': 'Probe', 'execution_id': 'test-run',
           'deliver': 'local' if lane == 'alerts' else f'session:{lane}',
           'failure_deliver': f'session:{lane}'}
    assert _preflight_check_delivery(job) is None
    assert _preflight_check_delivery(dict(job, deliver='session:bogus'))
    turns = _record_turns(runner)
    content = f'CRON_NOTE_{lane}'
    for _ in range(2):
        assert await asyncio.to_thread(delivery._deliver_result, job, content,
                                        for_failure=lane == 'alerts') is None
    [note] = transcript_rows(authority.persistence, ref.session_id)
    assert note['display_metadata']['display_text'].endswith(content)
    assert note['display_kind'] == 'plugin_card' and content not in note['content']
    assert not turns


def test_owner_cancellation_is_not_named_delivery_success(tmp_path, monkeypatch):
    from concurrent.futures import Future
    from gateway import session_cron

    def cancel(coro, _loop):
        coro.close()
        future = Future()
        future.cancel()
        return future

    monkeypatch.setattr(session_cron, 'owner_for_home', lambda _home: (object(), object()))
    monkeypatch.setattr(asyncio, 'run_coroutine_threadsafe', cancel)
    error = session_cron.deliver_to_named_session(tmp_path, 'fixture', 'report', request_id='fixture')
    assert error and 'not confirmed' in error


@pytest.mark.asyncio
async def test_bot_receipt_for_display_only_note(tmp_path, monkeypatch):
    from gateway import session_bot
    from gateway.session_local_title import title_new_session
    from persistence.core.errors import AuthorityRefusal

    runner, authority, ref, actor = await _local(tmp_path, monkeypatch)
    title_new_session(authority, ref, 'Bot Chat')
    authority.sessions[ref.session_id].subscribers['viewer'] = actor
    conn = SimpleNamespace(authority=authority, actor=actor)
    payload = dict(profile='default', id='a' * 32, message='Scheduled report\n\nDISPLAY_ONLY',
                   display_only=True)
    turns = _record_turns(runner)
    first = await session_bot.deliver(conn, payload)
    assert first['status'] == 'queued'
    await authority._drain(ref)
    final = await session_bot.deliver(conn, payload)
    assert final['status'] == 'settled' and final['reply'] == ''
    assert final['admission_id'] == first['admission_id']
    with pytest.raises(AuthorityRefusal, match='admission_conflict'):
        await session_bot.deliver(conn, {k: v for k, v in payload.items() if k != 'display_only'})
    [note] = transcript_rows(authority.persistence, ref.session_id)
    assert note['display_metadata']['display_text'] == payload['message']
    assert note['display_kind'] == 'plugin_card' and 'DISPLAY_ONLY' not in note['content']
    assert not turns


@pytest.mark.asyncio
async def test_named_alert_does_not_use_or_create_a_chat_by_title(tmp_path, monkeypatch):
    from cron.scheduler_delivery import _deliver_result
    from gateway.session_local_title import title_new_session

    runner, authority, other, _ = await _local_with_consumer(tmp_path, monkeypatch)
    title_new_session(authority, other, 'Alerts')
    turns = _record_turns(runner)
    job = dict(id='first-alert', deliver='local', failure_deliver='session:alerts', execution_id='run-1')
    error = await asyncio.to_thread(_deliver_result, job, 'FIRST_ALERT', for_failure=True)
    assert error and 'session:alerts: note delivery not confirmed' in error
    assert authority.persistence.sessions.get_by_title('Alerts').session_id == other.session_id
    assert not transcript_rows(authority.persistence, other.session_id)
    assert not turns


@pytest.mark.asyncio
async def test_both_lanes_persist_by_the_time_scheduler_reports_success(tmp_path, monkeypatch):
    from cron.scheduler_delivery import _deliver_result

    runner, authority, _, actor = await _local_with_consumer(tmp_path, monkeypatch)
    refs = [_seed_lane(authority, actor, monkeypatch, lane) for lane in ('alerts', 'digest')]
    turns = _record_turns(runner)
    job = dict(id='both', deliver='session:alerts,session:digest', execution_id='both-run')
    for _ in range(2):
        assert await asyncio.to_thread(_deliver_result, job, 'TWO_LANE_REPORT') is None
        for ref in refs:
            [note] = transcript_rows(authority.persistence, ref.session_id)
            assert note['display_metadata']['display_text'].endswith('TWO_LANE_REPORT')
    assert not turns


@pytest.mark.asyncio
async def test_named_note_never_crosses_profile_home(tmp_path, monkeypatch):
    from cron.scheduler_delivery import _deliver_result

    runner, authority, _, actor = await _local_with_consumer(tmp_path / 'default', monkeypatch)
    ref = _seed_lane(authority, actor, monkeypatch, 'alerts')
    turns = _record_turns(runner)
    _, satellite, _, _ = await _local_with_consumer(tmp_path / 'other', monkeypatch)
    assert satellite.persistence.scope.profile_dir != authority.persistence.scope.profile_dir
    error = await asyncio.to_thread(_deliver_result, dict(id='isolation', deliver='session:alerts'),
                                    'PRIVATE_TO_SATELLITE')
    assert error and 'session:alerts: note delivery not confirmed' in error
    assert not transcript_rows(authority.persistence, ref.session_id)
    assert not turns


@pytest.mark.asyncio
async def test_named_note_with_no_mounted_runtime_is_persisted(tmp_path, monkeypatch):
    from gateway.session_completion_notes import note_if_unviewed

    runner, authority, ref, _ = await _local(tmp_path, monkeypatch)
    turns = _record_turns(runner)
    assert authority.sessions.pop(ref.session_id) is not None
    assert await note_if_unviewed(authority, ref, {
        'admission_id': 'readback-runtime-absent',
        'payload': {'text': 'COLD_NOTE', 'local_automation_v1': {
            'identity': '["cron","fixture","cold"]', 'cron_note': True,
        }},
    }) == ''
    [note] = transcript_rows(authority.persistence, ref.session_id)
    assert note['display_metadata']['display_text'] == 'COLD_NOTE'
    assert not turns


@pytest.mark.asyncio
async def test_standalone_run_parks_for_live_owner_without_false_delivery(tmp_path, monkeypatch):
    from cron import delivery_queue, scheduler
    from gateway import session_cron

    runner, authority, _, actor = await _local_with_consumer(tmp_path, monkeypatch)
    ref = _seed_lane(authority, actor, monkeypatch, 'digest')
    monkeypatch.delenv('_HERMES_CRON_EXTERNAL_WORKER', raising=False)
    turns = _record_turns(runner)
    job: dict = dict(id='standalone', deliver='session:digest', execution_id='standalone-run')
    wait = delivery_queue.enqueue_and_wait
    with monkeypatch.context() as worker:
        worker.setattr(session_cron, 'owner_for_home', lambda home: None)
        worker.setattr(delivery_queue, 'enqueue_and_wait', lambda *a, **kw: wait(*a, **kw, timeout=0))
        error = await asyncio.to_thread(scheduler._deliver_result, job, 'PARKED_NOTE')
        assert error is None
        assert job['last_delivery_queued']['canonical']['execution_id'] == job['execution_id']
        assert (delivery_queue.get_status(job['execution_id']) or {}).get('status') == 'pending'
    assert await asyncio.to_thread(scheduler.drain_delivery_queue, {}, asyncio.get_running_loop()) == 1
    assert (delivery_queue.get_status(job['execution_id']) or {}).get('status') == 'delivered'
    [note] = transcript_rows(authority.persistence, ref.session_id)
    assert note['display_metadata']['display_text'].endswith('PARKED_NOTE')
    assert not turns


@pytest.mark.asyncio
async def test_unowned_script_handoff_records_queued_then_settles(tmp_path, monkeypatch):
    from cron import delivery_queue, executions, incidents, jobs, scheduler
    from gateway import session_cron

    _, authority, _, actor = await _local_with_consumer(tmp_path, monkeypatch)
    ref = _seed_lane(authority, actor, monkeypatch, 'digest')
    monkeypatch.delenv('_HERMES_CRON_EXTERNAL_WORKER', raising=False)
    monkeypatch.setattr(scheduler, '_launch_external_cron_worker', lambda job: False)
    monkeypatch.setattr(scheduler, 'run_job', lambda job, **kw: (True, 'raw', 'SCRIPT_NOTE', None))
    (tmp_path / 'scripts').mkdir(exist_ok=True)
    (tmp_path / 'scripts' / 'fixture.sh').write_text('#!/bin/sh\nexit 0\n')
    job = jobs.create_job(prompt='fixture', schedule='every 1h', deliver='session:digest',
                          no_agent=True, script='fixture.sh')
    wait = delivery_queue.enqueue_and_wait
    with monkeypatch.context() as worker:
        worker.setattr(session_cron, 'owner_for_home', lambda home: None)
        worker.setattr(delivery_queue, 'enqueue_and_wait', lambda *a, **kw: wait(*a, **kw, timeout=0))
        assert await asyncio.to_thread(scheduler.run_one_job, job)
    row = executions.latest_execution(job['id']) or {}
    assert row['delivery_outcome'] == 'queued'
    assert (jobs.get_job(job['id']) or {}).get('last_status') == 'delivery_queued'
    assert not incidents.list_incidents()
    assert await asyncio.to_thread(scheduler.drain_delivery_queue, {}, asyncio.get_running_loop()) == 1
    assert (executions.latest_execution(job['id']) or {}).get('delivery_outcome') == 'delivered'
    assert (jobs.get_job(job['id']) or {}).get('last_status') == 'ok'
    assert not incidents.list_incidents()
    [note] = transcript_rows(authority.persistence, ref.session_id)
    assert note['display_metadata']['display_text'].endswith('SCRIPT_NOTE')


def test_standalone_mixed_job_still_sends_telegram_without_a_session_owner(monkeypatch):
    from cron import delivery_queue, scheduler
    from gateway import session_cron
    from gateway.config import GatewayConfig, Platform, PlatformConfig

    monkeypatch.delenv('_HERMES_CRON_EXTERNAL_WORKER', raising=False)
    monkeypatch.setattr(session_cron, 'owner_for_home', lambda home: None)
    config = GatewayConfig()
    config.platforms[Platform.TELEGRAM] = PlatformConfig(enabled=True)
    monkeypatch.setattr('gateway.config.load_gateway_config', lambda: config)
    sent = []

    async def send(platform, pconfig, chat_id, text, **kwargs):
        sent.append((chat_id, text))
        return {'success': True, 'message_id': 'receipt'}

    monkeypatch.setattr('gateway.outbound.send._send_to_platform', send)
    wait = delivery_queue.enqueue_and_wait
    monkeypatch.setattr(delivery_queue, 'enqueue_and_wait', lambda *a, **kw: wait(*a, **kw, timeout=0))
    job = dict(id='mixed', deliver='session:digest,telegram:fixture', execution_id='mixed-run')
    error = scheduler._deliver_result(job, 'MIXED_NOTE')
    assert len(sent) == 1 and sent[0][0] == 'fixture' and 'MIXED_NOTE' in sent[0][1]
    assert error and 'session:digest:' in error and 'no gateway' in error
    assert delivery_queue.get_status(job['execution_id']) is None