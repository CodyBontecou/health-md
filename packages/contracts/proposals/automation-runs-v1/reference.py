"""Executable semantics for healthmd.automation_run v1. Not a production store."""
from datetime import date, datetime
import re

SCHEMA = "healthmd.automation_run"
SCHEMA_VERSION = 1
MAX_RUNS_PER_AUTOMATION = 20
MAX_LISTED_UNSENT_DATES = 31

TRIGGERS = ("scheduled", "manual", "automation_app")
DESTINATIONS = ("myself_md", "agent_data_gateway", "local_folder", "connected_mac",
                "api_endpoint", "google_drive")
OUTCOMES = ("sent", "partial", "storage_full", "signed_out", "consent_required", "history_limit",
            "failed", "nothing_to_send")
ARTIFACT_RESULTS = ("accepted", "unauthorized", "consent_required", "quota_exceeded",
                    "history_limit", "rejected", "failed", "not_attempted")
FIX_BY_OUTCOME = {
    "sent": "none",
    "nothing_to_send": "none",
    "partial": "retry",
    "failed": "retry",
    "signed_out": "sign_in",
    "storage_full": "manage_storage",
    "consent_required": "ask_guardian",
    "history_limit": "open_apps_and_storage",
}
STOPPED_OUTCOMES = ("signed_out", "consent_required", "storage_full", "history_limit")
ID_PATTERN = re.compile(r"[A-Za-z0-9._:-]{1,64}")
INSTANT_PATTERN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
DATE_PATTERN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def owner_date(value):
    if not isinstance(value, str) or not DATE_PATTERN.fullmatch(value):
        raise ValueError("invalid owner date")
    date.fromisoformat(value)
    return value


def classify(artifacts):
    """artifacts: list of {"owner_date", "result"} in upload order.

    Returns the derived fields: outcome, fix, sent/unsent counts and dates.
    """
    by_date = {}
    for artifact in artifacts:
        day = owner_date(artifact["owner_date"])
        result = artifact["result"]
        if result not in ARTIFACT_RESULTS:
            raise ValueError("unknown artifact result")
        by_date.setdefault(day, []).append(result)

    sent = sorted(day for day, results in by_date.items()
                  if all(result == "accepted" for result in results))
    unsent = sorted(day for day in by_date if day not in sent)
    results = [artifact["result"] for artifact in artifacts]

    if not by_date:
        outcome = "nothing_to_send"
    elif "unauthorized" in results:
        outcome = "signed_out"
    elif "consent_required" in results:
        outcome = "consent_required"
    elif "quota_exceeded" in results:
        outcome = "storage_full"
    elif "history_limit" in results:
        outcome = "history_limit"
    elif not unsent:
        outcome = "sent"
    elif sent:
        outcome = "partial"
    else:
        outcome = "failed"

    return {
        "outcome": outcome,
        "fix": FIX_BY_OUTCOME[outcome],
        "sent_day_count": len(sent),
        "first_sent_date": sent[0] if sent else None,
        "last_sent_date": sent[-1] if sent else None,
        "unsent_dates": unsent[:MAX_LISTED_UNSENT_DATES],
        "unsent_day_count": len(unsent),
    }


def make_record(run_id, automation_id, trigger, destination, finished_at, metric_count, artifacts):
    record = {
        "schema": SCHEMA,
        "schema_version": SCHEMA_VERSION,
        "run_id": run_id,
        "automation_id": automation_id,
        "trigger": trigger,
        "destination": destination,
        "finished_at": finished_at,
        "metric_count": metric_count,
    }
    record.update(classify(artifacts))
    return validate(record)


def validate(record):
    """Returns the record if every rule holds, else raises ValueError. Unknown keys are ignored."""
    if not isinstance(record, dict):
        raise ValueError("not an object")

    def need(key):
        if key not in record:
            raise ValueError("missing " + key)
        return record[key]

    if need("schema") != SCHEMA or need("schema_version") != SCHEMA_VERSION \
            or isinstance(record["schema_version"], bool):
        raise ValueError("schema")
    for key in ("run_id", "automation_id"):
        value = need(key)
        if not isinstance(value, str) or not ID_PATTERN.fullmatch(value):
            raise ValueError(key)
    if need("trigger") not in TRIGGERS:
        raise ValueError("trigger")
    if need("destination") not in DESTINATIONS:
        raise ValueError("destination")
    finished = need("finished_at")
    if not isinstance(finished, str) or not INSTANT_PATTERN.fullmatch(finished):
        raise ValueError("finished_at")
    datetime.strptime(finished, "%Y-%m-%dT%H:%M:%SZ")
    outcome = need("outcome")
    if outcome not in OUTCOMES or need("fix") != FIX_BY_OUTCOME[outcome]:
        raise ValueError("outcome/fix")
    if outcome in STOPPED_OUTCOMES and record["destination"] != "myself_md":
        raise ValueError("Health.md Cloud outcome on another destination")

    def count(key):
        value = need(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise ValueError(key)
        return value

    sent = count("sent_day_count")
    unsent = count("unsent_day_count")
    count("metric_count")
    first, last = need("first_sent_date"), need("last_sent_date")
    if sent == 0:
        if first is not None or last is not None:
            raise ValueError("sent dates without sent days")
    else:
        if owner_date(first) > owner_date(last):
            raise ValueError("sent range")
        if sent == 1 and first != last:
            raise ValueError("one sent day needs one date")
    listed = need("unsent_dates")
    if not isinstance(listed, list) or len(listed) > MAX_LISTED_UNSENT_DATES:
        raise ValueError("unsent_dates")
    days = [owner_date(day) for day in listed]
    if days != sorted(set(days)) or len(days) > unsent:
        raise ValueError("unsent_dates order")
    if unsent > 0 and not days:
        raise ValueError("unsent days must be listed")

    if outcome == "nothing_to_send" and sent + unsent != 0:
        raise ValueError("nothing_to_send with days")
    if outcome == "sent" and (unsent != 0 or sent == 0):
        raise ValueError("sent with unsent days")
    if outcome == "partial" and (sent == 0 or unsent == 0):
        raise ValueError("partial counts")
    if outcome == "failed" and (sent != 0 or unsent == 0):
        raise ValueError("failed counts")
    if outcome in STOPPED_OUTCOMES and unsent == 0:
        raise ValueError("stopped run without unsent days")
    return record


def _order_key(record):
    return (record["finished_at"], record["run_id"])


def store_put(store, record):
    """store: dict automation_id -> list of records, newest first. Returns a new store."""
    validate(record)
    runs = [run for run in store.get(record["automation_id"], [])
            if run["run_id"] != record["run_id"]]
    runs.append(record)
    runs.sort(key=_order_key, reverse=True)
    result = dict(store)
    result[record["automation_id"]] = runs[:MAX_RUNS_PER_AUTOMATION]
    return result


def store_delete_automation(store, automation_id):
    result = dict(store)
    result.pop(automation_id, None)
    return result


def title(record):
    outcome = record["outcome"]
    sent = record["sent_day_count"]
    if outcome == "sent":
        return "Sent 1 day" if sent == 1 else "Sent %d days" % sent
    if outcome == "partial":
        return "Sent %d of %d days" % (sent, sent + record["unsent_day_count"])
    return {
        "storage_full": "Storage full",
        "signed_out": "Signed out of Health.md Cloud",
        "consent_required": "Waiting for a parent or guardian",
        "history_limit": "Older than your history limit",
        "failed": "Didn't send",
        "nothing_to_send": "Nothing new to send",
    }[outcome]
