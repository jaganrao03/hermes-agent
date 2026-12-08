"""Best-effort Web Push for cron output written to an in-app session lane.

The pwa-push plugin pushes after every LLM turn, but lane deliveries are plain
SQLite inserts (``agent.alerts_session.append_alert``) with no turn. Without
this bridge they appear in the webapp silently. Send the same payload the
plugin uses, and never let a notification failure fail the delivery.
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)


def _plugin_dir() -> Path | None:
    from hermes_constants import get_default_hermes_root

    root = Path(get_default_hermes_root()) / "plugins" / "pwa-push"
    return root if (root / "pushcore").is_dir() else None


def _settings() -> dict[str, Any]:
    try:
        from cron.scheduler import load_config

        cfg = load_config() or {}
        entries = (cfg.get("plugins") or {}).get("entries") or {}
        return dict((entries.get("pwa-push") or {}).get("settings") or {})
    except Exception:
        return {}


def _has_bot_chat(job: dict, *, for_failure: bool) -> bool:
    raw = (job.get("failure_deliver") if for_failure and job.get("failure_deliver") else job.get("deliver")) or ""
    return "bot-chat" in str(raw).lower()


def notify_lane(
    job: dict[str, Any],
    content: str,
    session_id: str,
    *,
    for_failure: bool = False,
) -> None:
    """Push one lane message to the user's devices; no-op when pwa-push is absent.

    A job already delivering to ``bot-chat`` gets its push from the plugin's
    post-turn hook, so skip it here to avoid a duplicate alert.
    """
    if not content or not session_id or _has_bot_chat(job, for_failure=for_failure):
        return

    plugin = _plugin_dir()
    if plugin is None:
        return

    try:
        if str(plugin) not in sys.path:
            sys.path.insert(0, str(plugin))

        from pushcore import keys, notify
        from pushcore.store import Store

        from hermes_constants import get_default_hermes_root

        data = Path(get_default_hermes_root()) / "plugin-data" / "pwa-push"
        store = Store(data)
        if store.count() == 0:
            return
        vapid = keys.load(data)
        name = str(job.get("name") or job.get("id") or "Cron")
        prefix = "⚠ " if for_failure else ""
        result = notify.notify_turn(
            store,
            vapid,
            session_id=session_id,
            text=f"{prefix}{name}: {content}",
            settings=_settings(),
        )
        log.debug("webapp push for job '%s': %s", job.get("id", "?"), result)
    except Exception:  # a notification must never break a delivery
        log.warning("webapp push failed for job '%s'", job.get("id", "?"), exc_info=True)
