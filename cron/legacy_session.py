"""Resolve old Alerts/Digest addresses without seeding chats or crossing profiles."""

import hashlib

CHAT_IDS = {
    f"session:{lane}": f"local-{hashlib.sha256(seed).hexdigest()}"
    for lane, seed in (("alerts", b"hermes-alerts-session"), ("digest", b"hermes-alerts-session:digest"))
}


def target(token: str) -> dict | None:
    """Use the original seeded chat ID; the owning gateway checks it's present."""
    chat_id = CHAT_IDS.get(token.lower())
    if chat_id is None:
        return None
    return {"platform": "local", "chat_id": chat_id, "thread_id": None, "_resolved_from": "legacy_session"}