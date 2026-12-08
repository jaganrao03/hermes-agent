"""``session:<lane>`` jobs append their output in-app instead of pushing it outward."""

from cron.scheduler_delivery import _deliver_result, _session_delivery_lanes


class TestSessionLaneParsing:
    def test_session_lane_is_recognized(self):
        assert _session_delivery_lanes({"deliver": "session:alerts"}) == ["alerts"]

    def test_lane_survives_a_mixed_target_list(self):
        assert _session_delivery_lanes({"deliver": "session:alerts,bot-chat:deals"}) == ["alerts"]

    def test_file_lane_is_not_a_session(self):
        assert _session_delivery_lanes({"deliver": "local"}) == []

    def test_failure_lane_override_is_honoured(self):
        job = {"deliver": "session:alerts", "failure_deliver": "local"}

        assert _session_delivery_lanes(job, for_failure=True) == []


def _capture(monkeypatch):
    calls = []

    def fake_append(content, **kwargs):
        calls.append((content, kwargs))
        return {"session_id": "local-x", "message_id": 1, "session_title": "Alerts"}

    from agent import alerts_session

    monkeypatch.setattr(alerts_session, "append_alert", fake_append)
    monkeypatch.setattr("cron.scheduler_delivery._record_delivery_verification", lambda *a, **k: None)
    monkeypatch.setattr("cron.webapp_push.notify_lane", lambda *a, **k: None)

    return calls


def test_session_only_job_delivers_without_an_outward_target(monkeypatch):
    calls = _capture(monkeypatch)

    error = _deliver_result({"id": "j1", "name": "disk-watch", "deliver": "session:alerts"}, "disk at 91%")

    assert error is None
    assert calls and calls[0][0] == "disk at 91%"
    assert calls[0][1]["lane"] == "alerts"
    assert calls[0][1]["job_name"] == "disk-watch"


def test_silent_run_leaves_no_message(monkeypatch):
    calls = _capture(monkeypatch)

    error = _deliver_result({"id": "j2", "name": "trading", "deliver": "session:alerts"}, "NO_REPLY")

    assert error is None
    assert calls == []


def test_storage_failure_is_reported_not_swallowed(monkeypatch):
    from agent import alerts_session

    def boom(content, **kwargs):
        raise RuntimeError("database is locked")

    monkeypatch.setattr(alerts_session, "append_alert", boom)
    monkeypatch.setattr("cron.scheduler_delivery._record_delivery_verification", lambda *a, **k: None)

    error = _deliver_result({"id": "j3", "name": "rent", "deliver": "session:alerts"}, "rent posted")

    assert error == "session:alerts: database is locked"


def test_lane_append_pushes_to_the_webapp(monkeypatch):
    calls = _capture(monkeypatch)
    pushes = []

    monkeypatch.setattr(
        "cron.webapp_push.notify_lane",
        lambda job, content, session_id, **kwargs: pushes.append((job["id"], content, session_id, kwargs)),
    )

    error = _deliver_result({"id": "j4", "name": "disk-watch", "deliver": "session:alerts"}, "disk at 91%")

    assert error is None
    assert calls
    assert pushes == [("j4", "disk at 91%", "local-x", {"for_failure": False})]


def test_preflight_accepts_an_in_app_lane():
    from cron.scheduler_preflight import _preflight_check_delivery

    assert _preflight_check_delivery({"deliver": "session:alerts"}) is None
    assert _preflight_check_delivery({"deliver": "session:digest,bot-chat:deals"}) is None
    assert _preflight_check_delivery({"deliver": "session:"}) is not None
