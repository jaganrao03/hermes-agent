"""Non-cron sessions may use LOWER compaction/prune triggers than cron.

``compression.interactive_threshold_tokens`` and ``compression.interactive_proactive_prune_tokens``
are opt-in (unset = no change). Cron agents (platform "cron") always keep the global values.
"""

from types import SimpleNamespace

import pytest

from agent.agent_init import _parse_compression_config


def _agent(platform=None):
    return SimpleNamespace(
        model="m", provider="openrouter", api_mode="chat_completions", quiet_mode=True, platform=platform
    )


def _cfg(**kw):
    base = {"threshold_tokens": 150000, "proactive_prune_tokens": 0}
    base.update(kw)
    return {"compression": base}


def test_unset_keys_change_nothing():
    cs = _parse_compression_config(_agent(), _cfg(), "telegram")
    assert cs.threshold_tokens == 150000
    assert cs.proactive_prune_tokens == 0


@pytest.mark.parametrize("platform", ["cli", "telegram", "desktop", None])
def test_interactive_caps_apply_to_non_cron(platform):
    cs = _parse_compression_config(
        _agent(), _cfg(interactive_threshold_tokens=110000, interactive_proactive_prune_tokens=70000), platform
    )
    assert cs.threshold_tokens == 110000
    assert cs.proactive_prune_tokens == 70000


def test_cron_keeps_global_values():
    cs = _parse_compression_config(
        _agent(), _cfg(interactive_threshold_tokens=110000, interactive_proactive_prune_tokens=70000), "cron"
    )
    assert cs.threshold_tokens == 150000
    assert cs.proactive_prune_tokens == 0


def test_cron_detected_from_agent_platform_when_arg_missing():
    cs = _parse_compression_config(
        _agent("cron"), _cfg(interactive_threshold_tokens=110000, interactive_proactive_prune_tokens=70000)
    )
    assert (cs.threshold_tokens, cs.proactive_prune_tokens) == (150000, 0)


def test_interactive_cap_never_raises_the_global_cap():
    cs = _parse_compression_config(_agent(), _cfg(interactive_threshold_tokens=400000), "cli")
    assert cs.threshold_tokens == 150000


def test_interactive_prune_never_raises_a_lower_global_prune():
    cs = _parse_compression_config(
        _agent(), _cfg(proactive_prune_tokens=50000, interactive_proactive_prune_tokens=70000), "cli"
    )
    assert cs.proactive_prune_tokens == 50000


@pytest.mark.parametrize("bad", [0, -5, True, 1.5, "abc", None])
def test_invalid_interactive_threshold_is_ignored(bad):
    cs = _parse_compression_config(_agent(), _cfg(interactive_threshold_tokens=bad), "cli")
    assert cs.threshold_tokens == 150000
