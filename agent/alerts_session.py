"""Append job alerts to one durable "Alerts" session inside the transcript store.

Cron output used to leave the box (Telegram) because that was the only *push*
channel. This module gives every job a single session the webapp and desktop
already know how to read, so alerts accumulate as ordinary messages: searchable,
scrollable, and reachable from the phone drawer without a third-party app.

Writes are plain SQLite inserts into the same schema the app uses. The triggers
on ``messages`` fill ``message_uid``, ``display_order`` and the FTS index, so an
inserted row is an ordinary message as far as the sidebar and search are
concerned. Session aggregates (``message_count``, ``last_activity_at``,
``transcript_revision``) are bumped in the same transaction so the UI treats the
conversation as changed rather than relying on a cache it no longer trusts.
"""

from __future__ import annotations

import hashlib
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

# Stable ids: the same slot every time, so alerts never scatter across sessions.
_SESSION_SEED = b"hermes-alerts-session"
_SESSION_HEX = hashlib.sha256(_SESSION_SEED).hexdigest()
SESSION_ID = f"local-{_SESSION_HEX}"
SESSION_TITLE = "Alerts"


def session_for_lane(lane: str) -> tuple[str, str]:
    """Stable ``(session_id, title)`` for a lane name.

    ``alerts`` keeps the original seeded id so sessions created before lanes
    existed are reused rather than duplicated; any other lane derives its own id
    from the same seed shape.
    """
    name = (lane or "alerts").strip().lower() or "alerts"

    if name == "alerts":
        return SESSION_ID, SESSION_TITLE

    seed = f"{_SESSION_SEED.decode()}:{name}".encode()

    return f"local-{hashlib.sha256(seed).hexdigest()}", name.title()


def default_db_path() -> Path:
    """The profile's state.db (``HERMES_HOME`` aware)."""
    from hermes_cli.config import get_hermes_home

    return Path(get_hermes_home()) / "state.db"


def _connect(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=10.0)
    # The gateway holds this database open; wait rather than fail a delivery.
    conn.execute("PRAGMA busy_timeout = 8000")
    return conn


def ensure_session(conn: sqlite3.Connection, session_id: str, title: str = SESSION_TITLE) -> str:
    """Create the alert session if it is missing; return its id."""
    row = conn.execute("SELECT id FROM sessions WHERE id = ?", (session_id,)).fetchone()

    if row is not None:
        return session_id

    now = time.time()
    # Create a legacy-shaped (route-less) row on purpose: the gateway adopts
    # desktop history into a local receipt on first open. A bare 'local' row
    # with a route but no receipt is unopenable (restore refuses it).
    conn.execute(
        """
        INSERT INTO sessions (
            id, source, session_key, chat_id, chat_type, started_at, title, title_source,
            created_source, pinned, archived, hidden, message_count, last_activity_at
        ) VALUES (?, 'desktop', NULL, NULL, 'dm', ?, ?, 'user', 'system', 1, 0, 0, 0, ?)
        """,
        (session_id, now, title, now),
    )

    return session_id


def _format_message(content: str, *, job_name: Optional[str], job_id: Optional[str]) -> str:
    """A header line so a long inbox stays scannable, then the alert body."""
    stamp = datetime.now().strftime("%b %d, %H:%M")
    label = job_name or job_id or "job"

    return f"**{stamp} · {label}**\n\n{content.strip()}"


def append_alert(
    content: str,
    *,
    job_name: Optional[str] = None,
    job_id: Optional[str] = None,
    lane: str = "alerts",
    db_path: Optional[Path] = None,
) -> dict[str, Any]:
    """Append one alert as a message in the lane's session.

    Returns ``{"session_id", "message_id", "session_title"}``. Raises on any
    storage failure so a delivery result can report it instead of pretending the
    alert was recorded.
    """
    text = (content or "").strip()

    if not text:
        raise ValueError("refusing to append an empty alert")

    path = Path(db_path) if db_path is not None else default_db_path()

    if not path.exists():
        raise FileNotFoundError(f"state.db not found at {path}")

    session_id, title = session_for_lane(lane)
    conn = _connect(path)

    try:
        with conn:  # one transaction: session row + message + aggregates
            session_id = ensure_session(conn, session_id, title)
            now = time.time()
            body = _format_message(text, job_name=job_name, job_id=job_id)
            cur = conn.execute(
                """
                INSERT INTO messages (session_id, role, content, timestamp, active)
                VALUES (?, 'assistant', ?, ?, 1)
                """,
                (session_id, body, now),
            )
            conn.execute(
                """
                UPDATE sessions
                   SET message_count = COALESCE(message_count, 0) + 1,
                       last_activity_at = ?,
                       transcript_revision = COALESCE(transcript_revision, 0) + 1,
                       ended_at = NULL
                 WHERE id = ?
                """,
                (now, session_id),
            )
            message_id = cur.lastrowid
    finally:
        conn.close()

    return {"session_id": session_id, "message_id": message_id, "session_title": title}
