"""Executable Family Cloud v1 proposal semantics.

NOT a server, store, HTTP handler or authorization service. This module states,
as code, which records a viewer may read from another family member's store,
which upload and management requests are allowed, and what deletion removes.
Hosted implementations (the myself.md Worker) must reproduce the language-neutral
vectors in ``vectors/`` exactly. Standard library only.
"""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import json
import re
from typing import Optional

FAMILY_SHARE_SCHEMA = "healthmd.family_share"
GRANT_SCHEMA = "healthmd.agent_data_grant"
SCHEMA_VERSION = 1

# Frozen v1 sensitivity classes. A record carries the classes its metrics belong
# to (resolved by the store from the metric registry); a share must opt in to
# every class a record carries before that record becomes visible.
SENSITIVE_CLASSES = frozenset({
    "reproductive_health",
    "mental_health",
    "symptoms",
    "clinical",
    "medications",
    "location",
})

UPLOAD_TOKEN_INACTIVITY = timedelta(days=30)
MAX_IDENTIFIERS = 512
DETAIL_LEVELS = frozenset({"common", "lossless"})


# ---------------------------------------------------------------- parsing

def strict_json(text):
    """Parse JSON, rejecting duplicate object keys."""
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("duplicate field")
            result[key] = value
        return result
    return json.loads(text, object_pairs_hook=pairs)


def exact_object(value, required, optional=()):
    if not isinstance(value, dict):
        raise ValueError("expected object")
    keys = set(value)
    if not set(required) <= keys or not keys <= set(required) | set(optional):
        raise ValueError("invalid fields")
    return value


def civil(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("invalid civil date")
    return date.fromisoformat(value)


def instant(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})",
        value,
    ):
        raise ValueError("invalid instant")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed.astimezone(timezone.utc)


def identifiers(values, limit=MAX_IDENTIFIERS):
    if (not isinstance(values, list) or not values or len(values) > limit
            or len(set(values)) != len(values)
            or not all(isinstance(v, str) and 0 < len(v) <= 512 for v in values)):
        raise ValueError("invalid identifiers")
    return tuple(values)


def account_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        raise ValueError("invalid account id")
    return value


# ---------------------------------------------------------------- selections
# Same semantics as agent-data v1 (apps/cli/crates/healthmd-operations/src/data.rs).

@dataclass(frozen=True)
class Selection:
    kind: str  # "all_available" | "explicit" | "exact"
    values: tuple = ()
    start: Optional[object] = None
    end: Optional[object] = None

    @staticmethod
    def ids(value, field):
        if value == {"type": "all_available"}:
            return Selection("all_available")
        exact_object(value, ["type", field])
        if value["type"] != "explicit":
            raise ValueError("invalid selection")
        limit = MAX_IDENTIFIERS if field == "metric_ids" else 128
        return Selection("explicit", identifiers(value[field], limit))

    @staticmethod
    def dates(value):
        if value == {"type": "all_available"}:
            return Selection("all_available")
        exact_object(value, ["type", "start_date", "end_date"])
        if value["type"] != "exact":
            raise ValueError("invalid date selection")
        start, end = civil(value["start_date"]), civil(value["end_date"])
        if start > end:
            raise ValueError("invalid date range")
        return Selection("exact", start=start, end=end)

    @staticmethod
    def times(value):
        if value == {"type": "all_available"}:
            return Selection("all_available")
        exact_object(value, ["type", "start_inclusive", "end_exclusive"])
        if value["type"] != "exact":
            raise ValueError("invalid time selection")
        start, end = instant(value["start_inclusive"]), instant(value["end_exclusive"])
        if start >= end:
            raise ValueError("invalid time range")
        return Selection("exact", start=start, end=end)

    @property
    def all_available(self):
        return self.kind == "all_available"

    def has(self, value):
        return self.all_available or value in self.values

    def has_every(self, values):
        return bool(values) and all(self.has(v) for v in values)

    def date_matches(self, owner_date):
        if self.all_available:
            return True
        return owner_date is not None and self.start <= owner_date <= self.end

    def time_matches(self, start_time, end_time):
        if self.all_available:
            return True
        start = start_time or end_time
        if start is None:
            return False
        end = end_time or start
        if end > start:
            return start < self.end and end > self.start
        return self.start <= start < self.end


@dataclass(frozen=True)
class Grant:
    """agent_data_grant v1, unchanged."""
    metrics: Selection
    sources: Selection
    dates: Selection
    times: Selection
    detail_levels: frozenset
    bulk_download: bool

    @staticmethod
    def parse(value):
        exact_object(value, ["schema", "schema_version", "metrics", "sources", "dates",
                             "times", "detail_levels", "bulk_download"])
        if value["schema"] != GRANT_SCHEMA or value["schema_version"] != SCHEMA_VERSION:
            raise ValueError("unsupported grant")
        levels = value["detail_levels"]
        if (not isinstance(levels, list) or not levels or len(set(levels)) != len(levels)
                or not set(levels) <= DETAIL_LEVELS):
            raise ValueError("invalid detail levels")
        if not isinstance(value["bulk_download"], bool):
            raise ValueError("invalid bulk download")
        return Grant(Selection.ids(value["metrics"], "metric_ids"),
                     Selection.ids(value["sources"], "source_ids"),
                     Selection.dates(value["dates"]), Selection.times(value["times"]),
                     frozenset(levels), value["bulk_download"])

    def allows(self, record):
        return (record.detail_level in self.detail_levels
                and self.metrics.has_every(record.metric_ids)
                and self.sources.has(record.source_id)
                and self.dates.date_matches(record.owner_date)
                and self.times.time_matches(record.start_time, record.end_time))

    def allows_full_artifacts(self):
        return (self.bulk_download and self.metrics.all_available and self.sources.all_available
                and self.dates.all_available and self.times.all_available
                and self.detail_levels == DETAIL_LEVELS)


@dataclass(frozen=True)
class RecordRequest:
    """The filter part of an agent_data_query v1 ``records`` operation."""
    metrics: Selection
    sources: Selection
    dates: Selection
    times: Selection
    detail_level: str

    @staticmethod
    def parse(value):
        exact_object(value, ["metrics", "sources", "dates", "times", "detail_level"])
        if value["detail_level"] not in DETAIL_LEVELS:
            raise ValueError("invalid detail level")
        return RecordRequest(Selection.ids(value["metrics"], "metric_ids"),
                             Selection.ids(value["sources"], "source_ids"),
                             Selection.dates(value["dates"]), Selection.times(value["times"]),
                             value["detail_level"])

    def matches(self, record):
        return (record.detail_level == self.detail_level
                and self.metrics.has_every(record.metric_ids)
                and self.sources.has(record.source_id)
                and self.dates.date_matches(record.owner_date)
                and self.times.time_matches(record.start_time, record.end_time))


# ---------------------------------------------------------------- store model

@dataclass(frozen=True)
class Record:
    record_id: str
    artifact_id: str
    metric_ids: tuple
    source_id: str
    detail_level: str
    owner_date: Optional[date]
    start_time: Optional[datetime]
    end_time: Optional[datetime]
    sensitivity: Optional[frozenset]  # None = no registry classification (unclassified)

    @staticmethod
    def parse(value):
        exact_object(value, ["record_id", "artifact_id", "metric_ids", "source_id",
                             "detail_level", "owner_date", "start_time", "end_time",
                             "sensitivity"])
        sensitivity = value["sensitivity"]
        if sensitivity is not None:
            if (not isinstance(sensitivity, list) or len(set(sensitivity)) != len(sensitivity)
                    or not set(sensitivity) <= SENSITIVE_CLASSES):
                raise ValueError("invalid sensitivity")
            sensitivity = frozenset(sensitivity)
        if value["detail_level"] not in DETAIL_LEVELS:
            raise ValueError("invalid detail level")
        return Record(value["record_id"], value["artifact_id"], identifiers(value["metric_ids"]),
                      value["source_id"], value["detail_level"],
                      None if value["owner_date"] is None else civil(value["owner_date"]),
                      None if value["start_time"] is None else instant(value["start_time"]),
                      None if value["end_time"] is None else instant(value["end_time"]),
                      sensitivity)


@dataclass(frozen=True)
class Share:
    share_id: str
    owner: str
    viewer: str
    revision: int
    expires_at: Optional[datetime]
    grant: Grant
    sensitive_classes: frozenset

    @staticmethod
    def parse(value):
        exact_object(value, ["schema", "schema_version", "share_id", "owner", "viewer",
                             "revision", "expires_at", "grant", "sensitive_classes"])
        if value["schema"] != FAMILY_SHARE_SCHEMA or value["schema_version"] != SCHEMA_VERSION:
            raise ValueError("unsupported family share")
        owner, viewer = account_id(value["owner"]), account_id(value["viewer"])
        if owner == viewer:
            raise ValueError("a share needs two different accounts")
        revision = value["revision"]
        if not isinstance(revision, int) or isinstance(revision, bool) or revision < 1:
            raise ValueError("invalid revision")
        classes = value["sensitive_classes"]
        if (not isinstance(classes, list) or len(set(classes)) != len(classes)
                or not set(classes) <= SENSITIVE_CLASSES):
            raise ValueError("invalid sensitive classes")
        expires = value["expires_at"]
        return Share(account_id(value["share_id"]), owner, viewer, revision,
                     None if expires is None else instant(expires),
                     Grant.parse(value["grant"]), frozenset(classes))

    def sensitivity_allows(self, record):
        if record.sensitivity is None:
            # Unclassified metrics never ride along with "all": the owner must name them.
            return not self.grant.metrics.all_available
        return record.sensitivity <= self.sensitive_classes


@dataclass(frozen=True)
class Account:
    account_id: str
    family_id: Optional[str]
    guardian: Optional[str]
    consent_age_reached: bool

    @staticmethod
    def parse(key, value):
        exact_object(value, ["family_id", "guardian", "consent_age_reached"])
        if not isinstance(value["consent_age_reached"], bool):
            raise ValueError("invalid consent flag")
        guardian = value["guardian"]
        return Account(account_id(key),
                       None if value["family_id"] is None else account_id(value["family_id"]),
                       None if guardian is None else account_id(guardian),
                       value["consent_age_reached"])


def parse_directory(value):
    if not isinstance(value, dict):
        raise ValueError("invalid directory")
    return {key: Account.parse(key, item) for key, item in value.items()}


# ---------------------------------------------------------------- visibility

def active_share(shares, directory, owner, viewer, now):
    """The one share that governs owner -> viewer right now, or None."""
    matches = [s for s in shares if s.owner == owner and s.viewer == viewer]
    if len(matches) > 1:
        raise ValueError("more than one share for an ordered pair")
    if not matches:
        return None
    share = matches[0]
    owner_account, viewer_account = directory.get(owner), directory.get(viewer)
    if (owner_account is None or viewer_account is None or owner_account.family_id is None
            or owner_account.family_id != viewer_account.family_id):
        return None  # leaving or being removed from the family ends every share at once
    if share.expires_at is not None and now >= share.expires_at:
        return None
    return share


def record_visible(record, owner, viewer, shares, directory, now):
    if viewer == owner:
        return True
    share = active_share(shares, directory, owner, viewer, now)
    return share is not None and share.grant.allows(record) and share.sensitivity_allows(record)


def visible_records(store, owner, viewer, shares, directory, request, now):
    """Record ids from ``owner``'s store that ``viewer`` may read for ``request``.

    Owner's store, limited by the share, limited by the request. Sorted.
    """
    return sorted(r.record_id for r in store
                  if request.matches(r) and record_visible(r, owner, viewer, shares, directory, now))


def visible_artifacts(store, owner, viewer, shares, directory, now):
    """Whole-artifact ids ``viewer`` may download byte for byte. Sorted."""
    artifacts = sorted({r.artifact_id for r in store})
    if viewer == owner:
        return artifacts
    share = active_share(shares, directory, owner, viewer, now)
    if share is None or not share.grant.allows_full_artifacts():
        return []
    return [a for a in artifacts
            if all(share.sensitivity_allows(r) for r in store if r.artifact_id == a)]


@dataclass(frozen=True)
class Insight:
    insight_id: str
    inputs: tuple  # ((owner, (record_id, ...)), ...)

    @staticmethod
    def parse(value):
        exact_object(value, ["insight_id", "inputs"])
        inputs = value["inputs"]
        if not isinstance(inputs, list) or not inputs:
            raise ValueError("an insight cites at least one input")
        parsed = []
        for item in inputs:
            exact_object(item, ["owner", "record_ids"])
            parsed.append((account_id(item["owner"]), identifiers(item["record_ids"])))
        owners = [o for o, _ in parsed]
        if len(set(owners)) != len(owners):
            raise ValueError("one input per owner")
        return Insight(value["insight_id"], tuple(parsed))


def insight_visible(insight, viewer, stores, shares, directory, now):
    """A finding is visible only if the viewer can read every record it cites, now.

    A cited record that no longer exists (deleted) hides the finding from everyone
    until it is recomputed.
    """
    for owner, record_ids in insight.inputs:
        by_id = {r.record_id: r for r in stores.get(owner, ())}
        for record_id in record_ids:
            record = by_id.get(record_id)
            if record is None or not record_visible(record, owner, viewer, shares, directory, now):
                return False
    return True


# ---------------------------------------------------------------- authority

PRINCIPALS = frozenset({"person", "agent", "upload_token"})
OPERATIONS = {
    "person": frozenset({"read", "manage"}),
    "agent": frozenset({"read"}),  # the member's own assistant or an in-app/scheduled agent
    "upload_token": frozenset({"ingest"}),
}
MANAGE_ACTIONS = frozenset({"share_widen", "share_narrow", "delete"})


def may_manage(actor, principal, action, owner, directory):
    """Who may change ``owner``'s shares or delete ``owner``'s data.

    Only a signed-in person, never an agent or an upload token. Below the age of
    digital consent the guardian widens shares; the child and the guardian may
    both narrow shares and delete. From that age on, only the owner.
    """
    if principal not in PRINCIPALS or action not in MANAGE_ACTIONS:
        raise ValueError("invalid management request")
    if principal != "person":
        return False
    account = directory.get(owner)
    if account is None:
        return False
    if account.consent_age_reached:
        return actor == owner
    is_guardian = account.guardian is not None and actor == account.guardian
    if action == "share_widen":
        return is_guardian
    return is_guardian or actor == owner


@dataclass(frozen=True)
class UploadToken:
    token_hash: str
    account: str
    device: str
    profile: str
    last_used_at: datetime
    revoked: bool
    device_connected: bool

    @staticmethod
    def parse(value):
        exact_object(value, ["token_hash", "account", "device", "profile", "last_used_at",
                             "revoked", "device_connected"])
        if not re.fullmatch(r"[0-9a-f]{64}", str(value["token_hash"])):
            raise ValueError("invalid token hash")
        return UploadToken(value["token_hash"], account_id(value["account"]),
                           account_id(value["device"]), account_id(value["profile"]),
                           instant(value["last_used_at"]), bool(value["revoked"]),
                           bool(value["device_connected"]))


def classify_upload(tokens, presented_hash, byte_count, used_bytes, quota_bytes, now):
    """Transport-level admission of one ingest request, before v1 receipt classification.

    Returns ("unauthorized", None), ("quota_exceeded", None) or ("admit", owner).
    The owner always comes from the token, never from the manifest. Neither
    transport error is a receipt; both are health-free.
    """
    if presented_hash is None:
        return ("unauthorized", None)
    token = next((t for t in tokens if t.token_hash == presented_hash), None)
    if (token is None or token.revoked or not token.device_connected
            or now - token.last_used_at > UPLOAD_TOKEN_INACTIVITY):
        return ("unauthorized", None)
    if used_bytes + byte_count > quota_bytes:
        return ("quota_exceeded", None)
    return ("admit", token.account)


def operation_allowed(principal, operation):
    if principal not in PRINCIPALS:
        raise ValueError("invalid principal")
    return operation in OPERATIONS[principal]


# ---------------------------------------------------------------- deletion

def parse_delete_selection(value):
    if value == {"type": "all"}:
        return ("all",)
    if isinstance(value, dict) and value.get("type") == "dates":
        exact_object(value, ["type", "start_date", "end_date"])
        start, end = civil(value["start_date"]), civil(value["end_date"])
        if start > end:
            raise ValueError("invalid date range")
        return ("dates", start, end)
    if isinstance(value, dict) and value.get("type") == "metrics":
        exact_object(value, ["type", "metric_ids"])
        return ("metrics", frozenset(identifiers(value["metric_ids"])))
    raise ValueError("invalid delete selection")


def delete_removes(record, selection):
    kind = selection[0]
    if kind == "all":
        return True
    if kind == "dates":
        return record.owner_date is not None and selection[1] <= record.owner_date <= selection[2]
    # A record attributed to any deleted metric goes, even if it also carries others.
    return bool(selection[1] & set(record.metric_ids))


def apply_delete(store, selection):
    """Return (remaining records, sorted removed record ids)."""
    removed = sorted(r.record_id for r in store if delete_removes(r, selection))
    gone = set(removed)
    return [r for r in store if r.record_id not in gone], removed
