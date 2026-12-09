"""Reconcile stale queued badges against receipts; never replay a delivery."""
from pathlib import Path


def _settled_targets(snapshot):
    from bots.live_delivery import read_delivery_result
    from hermes_cli.profiles import get_profile_dir
    from hermes_constants import get_hermes_home

    badges = snapshot.get("last_delivery_queued")
    if not isinstance(badges, dict):
        return set()
    settled = set()
    for target, badge in badges.items():
        profile = target.removeprefix("bot-chat:")
        if profile == target or not isinstance(badge, dict) or badge.get("status") not in ("queued", "claimed"):
            continue
        try:
            home = (get_hermes_home() if profile == "(own)" else get_profile_dir(profile)).resolve()
            key = badge["delivery_id"]
            receipt = read_delivery_result(home, key)
            if (receipt and receipt.get("status") == "settled" and receipt.get("delivery_id") == key
                    and receipt.get("admission_id") and Path(receipt["profile_home"]).resolve() == home):
                settled.add(target)
        except (OSError, ValueError, TypeError, KeyError):
            continue  # No verifiable receipt, no change or retry.
    return settled


def reconcile_bot_chat_badges():
    from cron.jobs import _with_job, load_jobs, save_jobs

    for snapshot in load_jobs():
        settled = _settled_targets(snapshot)
        if not settled:
            continue

        def apply(jobs, _index, job):
            # Do not change a newer run or a different receipt swapped in by a concurrent delivery.
            if any(job.get(k) != snapshot.get(k) for k in ("last_run_at", "last_delivery_queued")):
                return
            remaining = {k: v for k, v in job["last_delivery_queued"].items() if k not in settled}
            job["last_delivery_queued"] = remaining or None
            if not remaining and job.get("last_status") == "delivery_queued":
                job["last_status"] = "delivery_failed" if job.get("last_delivery_error") else "ok"
            save_jobs(jobs)

        _with_job(snapshot["id"], apply)
