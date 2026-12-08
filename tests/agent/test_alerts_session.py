import sqlite3

from agent.alerts_session import ensure_session


def _conn() -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.execute(
        """
        CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            source TEXT,
            session_key TEXT,
            chat_id TEXT,
            chat_type TEXT,
            started_at REAL,
            title TEXT,
            title_source TEXT,
            created_source TEXT,
            pinned INTEGER,
            archived INTEGER,
            hidden INTEGER,
            message_count INTEGER,
            last_activity_at REAL
        )
        """
    )
    return conn


def test_ensure_session_creates_route_less_row():
    conn = _conn()
    sid = ensure_session(conn, "local-test", "Alerts")
    row = conn.execute(
        "SELECT source, session_key, chat_id, title, message_count FROM sessions WHERE id = ?",
        (sid,),
    ).fetchone()
    assert row == ("desktop", None, None, "Alerts", 0)


def test_ensure_session_is_idempotent():
    conn = _conn()
    ensure_session(conn, "local-test")
    ensure_session(conn, "local-test")
    assert conn.execute("SELECT count(*) FROM sessions").fetchone()[0] == 1
