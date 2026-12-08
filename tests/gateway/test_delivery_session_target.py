"""``session:<name>`` keeps cron output inside the app instead of leaving the box."""

import pytest

from gateway.config import GatewayConfig
from gateway.delivery import DeliveryRouter, DeliveryTarget


class TestSessionTargetParse:
    def test_roundtrip(self):
        target = DeliveryTarget.parse("session:alerts")

        assert target.session_key == "alerts"
        assert target.to_string() == "session:alerts"

    def test_empty_name_is_unknown_not_local(self):
        target = DeliveryTarget.parse("session:")

        assert target.session_key is None
        assert target.unknown_platform == "session:"

    def test_other_targets_are_untouched(self):
        assert DeliveryTarget.parse("telegram:123").session_key is None
        assert DeliveryTarget.parse("local").session_key is None
        assert DeliveryTarget.parse("origin").is_origin


@pytest.mark.asyncio
async def test_session_target_appends_instead_of_writing_a_file(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))

    calls = []
    from agent import alerts_session

    def fake_append(content, **kwargs):
        calls.append((content, kwargs))
        return {"session_id": "local-x", "message_id": 1, "session_title": "Alerts"}

    monkeypatch.setattr(alerts_session, "append_alert", fake_append)

    router = DeliveryRouter(GatewayConfig())
    result = await router.deliver(
        "disk at 91%", [DeliveryTarget.parse("session:alerts")], job_id="abc", job_name="disk-watch"
    )

    assert result["session:alerts"]["success"], result
    assert calls and calls[0][0] == "disk at 91%"
    assert calls[0][1]["job_name"] == "disk-watch"
    # The file lane must stay quiet: this target is not "local".
    assert not list(tmp_path.rglob("*.md"))
