"""Behavior tests for the myself.md Cloud sharing v1 proposal; no hosted implementation runs here.

1. Every language-neutral vector in vectors/cloud-sharing-v1.json must hold.
2. Seeded randomized checks state the isolation guarantees directly: a viewer
   never reads a record outside the owner's store, the share or the request.
"""
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
import json
import pathlib
import random
import unittest

import reference as ref

HERE = pathlib.Path(__file__).resolve().parent
VECTORS = ref.strict_json((HERE / "vectors" / "cloud-sharing-v1.json").read_text())
SCHEMA = json.loads((HERE / "data-share.schema.json").read_text())


def world(case):
    directory = ref.parse_directory(case.get("directory", VECTORS["world"]["directory"]))
    stores = {owner: [ref.Record.parse(r) for r in records]
              for owner, records in VECTORS["world"]["stores"].items()}
    shares = [ref.Share.parse(s) for s in case.get("shares", VECTORS["world"]["shares"])]
    return directory, stores, shares


class VectorTests(unittest.TestCase):
    def run_case(self, case):
        kind = case["kind"]
        if kind == "parse_share":
            try:
                ref.Share.parse(case["share"])
                valid = True
            except ValueError:
                valid = False
            self.assertEqual(valid, case["expected_valid"])
            return
        if kind == "operation_allowed":
            self.assertEqual(ref.operation_allowed(case["principal"], case["operation"]),
                             case["expected"])
            return
        if kind == "classify_upload":
            tokens = [ref.UploadToken.parse(t) for t in VECTORS["upload_tokens"]]
            outcome, owner = ref.classify_upload(
                tokens, case["presented_hash"] or None, case["artifact_app"], case["byte_count"],
                case["used_bytes"], case["quota_bytes"], ref.instant(case["now"]))
            self.assertEqual({"outcome": outcome, "owner": owner}, case["expected"])
            return
        directory, stores, shares = world(case)
        if kind == "may_manage":
            self.assertEqual(ref.may_manage(case["actor"], case["principal"], case["action"],
                                            case["owner"], directory), case["expected"])
        elif kind == "visible_records":
            got = ref.visible_records(stores.get(case["owner"], []), case["owner"], case["viewer"],
                                      shares, directory, ref.RecordRequest.parse(case["request"]),
                                      ref.instant(case["now"]))
            self.assertEqual(got, case["expected"])
        elif kind == "visible_artifacts":
            got = ref.visible_artifacts(stores.get(case["owner"], []), case["owner"],
                                        case["viewer"], shares, directory, ref.instant(case["now"]))
            self.assertEqual(got, case["expected"])
        elif kind == "insight_visible":
            got = ref.insight_visible(ref.Insight.parse(case["insight"]), case["viewer"], stores,
                                      shares, directory, ref.instant(case["now"]))
            self.assertEqual(got, case["expected"])
        elif kind == "apply_delete":
            _, removed = ref.apply_delete(stores[case["owner"]],
                                          ref.parse_delete_selection(case["selection"]))
            self.assertEqual(removed, case["expected_removed"])
        elif kind == "delete_then_insight":
            remaining, _ = ref.apply_delete(stores[case["owner"]],
                                            ref.parse_delete_selection(case["selection"]))
            stores[case["owner"]] = remaining
            got = ref.insight_visible(ref.Insight.parse(case["insight"]), case["viewer"], stores,
                                      shares, directory, ref.instant(case["now"]))
            self.assertEqual(got, case["expected"])
        else:
            self.fail(f"unknown vector kind {kind}")

    def test_vectors(self):
        self.assertEqual(VECTORS["schema"], "healthmd.cloud_sharing_vectors")
        names = [c["name"] for c in VECTORS["cases"]]
        self.assertEqual(len(names), len(set(names)), "vector names must be unique")
        for case in VECTORS["cases"]:
            with self.subTest(case["name"]):
                self.run_case(case)

    def test_every_vector_kind_is_covered(self):
        kinds = {c["kind"] for c in VECTORS["cases"]}
        self.assertEqual(kinds, {"visible_records", "visible_artifacts", "insight_visible",
                                 "may_manage", "operation_allowed", "classify_upload",
                                 "apply_delete", "delete_then_insight", "parse_share"})


class SchemaParityTests(unittest.TestCase):
    def test_schema_fields_match_reference_parser(self):
        self.assertEqual(set(SCHEMA["required"]), set(SCHEMA["properties"]))
        self.assertEqual(set(SCHEMA["required"]),
                         {"schema", "schema_version", "share_id", "owner", "audience", "revision",
                          "expires_at", "grant", "sensitive_classes"})
        self.assertFalse(SCHEMA["additionalProperties"])
        classes = set(SCHEMA["properties"]["sensitive_classes"]["items"]["enum"])
        self.assertEqual(classes, set(ref.SENSITIVE_CLASSES))

    def test_share_grant_is_agent_data_grant_without_metric_limit(self):
        agent = json.loads((HERE / "../../agent-data/v1/agent-data-grant.schema.json").read_text())
        defs = SCHEMA["$defs"]
        grant = dict(defs["share_grant"])
        self.assertEqual({k: v for k, v in grant.items() if k not in ("title", "properties")},
                         {k: v for k, v in agent.items()
                          if k not in ("$schema", "$id", "title", "properties", "$defs")})
        for name, selection in agent["$defs"].items():
            expected = json.loads(json.dumps(selection))
            if name == "metric_selection":
                del expected["oneOf"][1]["properties"]["metric_ids"]["maxItems"]
            self.assertEqual(defs["share_grant_" + name], expected, name)
        renamed = json.loads(json.dumps(grant["properties"]).replace("share_grant_", ""))
        self.assertEqual(renamed, agent["properties"])

    def test_vector_shares_parse(self):
        for share in VECTORS["world"]["shares"]:
            ref.Share.parse(share)


# ---------------------------------------------------------------- randomized isolation checks

METRICS = ["m:steps", "m:sleep", "m:heart", "m:cycle", "m:mood", "m:route", "m:provider"]
SENSITIVITY = {"m:cycle": {"reproductive_health"}, "m:mood": {"mental_health"},
               "m:route": {"location"}, "m:provider": None}
SOURCES = ["healthmd.health_data", "provider:whoop"]
BASE = date(2026, 3, 1)
NOW = datetime(2026, 3, 20, 12, tzinfo=timezone.utc)
ALL = ref.Selection("all_available")


def random_record(rng, index, owner):
    metrics = tuple(rng.sample(METRICS, rng.choice([1, 1, 1, 2])))
    classes = set()
    unclassified = False
    for m in metrics:
        value = SENSITIVITY.get(m, set())
        if value is None:
            unclassified = True
        else:
            classes |= value
    day = BASE + timedelta(days=rng.randrange(10))
    timed = rng.random() < 0.5
    start = datetime(day.year, day.month, day.day, rng.randrange(24), tzinfo=timezone.utc)
    return ref.Record(f"{owner}-r{index}", f"{owner}-art{index % 4}", metrics,
                      rng.choice(SOURCES), rng.choice(["common", "lossless"]),
                      None if rng.random() < 0.1 else day,
                      start if timed else None,
                      start + timedelta(minutes=rng.randrange(0, 90)) if timed else None,
                      None if unclassified else frozenset(classes))


def random_ids(rng, pool):
    if rng.random() < 0.4:
        return ALL
    return ref.Selection("explicit", tuple(rng.sample(pool, rng.randrange(1, len(pool) + 1))))


def random_dates(rng):
    if rng.random() < 0.5:
        return ALL
    a, b = sorted([rng.randrange(10), rng.randrange(10)])
    return ref.Selection("exact", start=BASE + timedelta(days=a), end=BASE + timedelta(days=b))


def random_times(rng):
    if rng.random() < 0.7:
        return ALL
    start = datetime(2026, 3, 1, tzinfo=timezone.utc) + timedelta(hours=rng.randrange(240))
    return ref.Selection("exact", start=start, end=start + timedelta(hours=rng.randrange(1, 72)))


def random_grant(rng):
    levels = rng.choice([{"common"}, {"lossless"}, {"common", "lossless"}])
    return ref.Grant(random_ids(rng, METRICS), random_ids(rng, SOURCES), random_dates(rng),
                     random_times(rng), frozenset(levels), rng.random() < 0.3)


def random_request(rng):
    return ref.RecordRequest(random_ids(rng, METRICS), random_ids(rng, SOURCES),
                             random_dates(rng), random_times(rng),
                             rng.choice(["common", "lossless"]))


class IsolationProperties(unittest.TestCase):
    ITERATIONS = 400

    def setUp(self):
        self.rng = random.Random(20261221)
        self.directory = {
            "a": ref.Account("a", "fam", None, True),
            "b": ref.Account("b", "fam", None, True),
            "c": ref.Account("c", "other", None, True),
            "k": ref.Account("k", "other", "c", False),
        }

    def scenario(self):
        rng = self.rng
        stores = {o: [random_record(rng, i, o) for i in range(rng.randrange(1, 12))] for o in "abc"}
        expires = None if rng.random() < 0.7 else NOW + timedelta(hours=rng.randrange(-48, 48))
        classes = frozenset(rng.sample(sorted(ref.SENSITIVE_CLASSES), rng.randrange(0, 3)))
        share = ref.Share("s1", "a", ref.Audience("person", "b"), 1, expires, random_grant(rng),
                          classes)
        return stores, share, random_request(rng)

    def family_share(self):
        rng = self.rng
        classes = frozenset(rng.sample(sorted(ref.SENSITIVE_CLASSES), rng.randrange(0, 3)))
        return ref.Share("s2", "a", ref.Audience("family", "fam"), 1, None, random_grant(rng),
                         classes)

    def test_viewer_sees_only_store_share_and_request(self):
        for _ in range(self.ITERATIONS):
            stores, share, request = self.scenario()
            got = set(ref.visible_records(stores["a"], "a", "b", [share], self.directory,
                                          request, NOW))
            by_id = {r.record_id: r for r in stores["a"]}
            self.assertTrue(got <= set(by_id), "never outside the owner's store")
            for record_id in got:
                record = by_id[record_id]
                self.assertTrue(share.grant.allows(record))
                self.assertTrue(request.matches(record))
                if record.sensitivity is None:
                    self.assertFalse(share.grant.metrics.all_available)
                else:
                    self.assertTrue(record.sensitivity <= share.sensitive_classes)
            if share.expires_at is not None and NOW >= share.expires_at:
                self.assertEqual(got, set())

    def test_shares_add_up_and_nothing_more(self):
        for _ in range(self.ITERATIONS):
            stores, share, request = self.scenario()
            family = self.family_share()
            both = set(ref.visible_records(stores["a"], "a", "b", [share, family],
                                           self.directory, request, NOW))
            each = (set(ref.visible_records(stores["a"], "a", "b", [share], self.directory,
                                            request, NOW))
                    | set(ref.visible_records(stores["a"], "a", "b", [family], self.directory,
                                              request, NOW)))
            self.assertEqual(both, each)
            # The family share never reaches someone in another family.
            self.assertEqual(ref.visible_records(stores["a"], "a", "c", [family],
                                                 self.directory, request, NOW), [])

    def test_no_share_no_data(self):
        for _ in range(self.ITERATIONS):
            stores, share, request = self.scenario()
            self.assertEqual(ref.visible_records(stores["a"], "a", "b", [], self.directory,
                                                 request, NOW), [])
            # A person share names one account; nobody else gets it.
            self.assertEqual(ref.visible_records(stores["a"], "a", "c", [share],
                                                 self.directory, request, NOW), [])
            # A minor outside the owner's family receives nothing, even when named.
            to_minor = replace(share, audience=ref.Audience("person", "k"),
                               expires_at=None)
            self.assertEqual(ref.visible_records(stores["a"], "a", "k", [to_minor],
                                                 self.directory, request, NOW), [])
            # A share from a to b never opens b -> a or a third member's store.
            self.assertEqual(ref.visible_records(stores["b"], "b", "a", [share],
                                                 self.directory, request, NOW), [])

    def test_narrowing_never_reveals_more(self):
        for _ in range(self.ITERATIONS):
            stores, share, request = self.scenario()
            before = set(ref.visible_records(stores["a"], "a", "b", [share], self.directory,
                                             request, NOW))
            fewer = replace(share, sensitive_classes=frozenset(
                list(share.sensitive_classes)[:max(0, len(share.sensitive_classes) - 1)]))
            narrow_levels = replace(share, grant=replace(share.grant, detail_levels=frozenset(
                sorted(share.grant.detail_levels)[:1])))
            for narrowed in (fewer, narrow_levels):
                after = set(ref.visible_records(stores["a"], "a", "b", [narrowed],
                                                self.directory, request, NOW))
                self.assertTrue(after <= before)

    def test_artifacts_never_leak_hidden_records(self):
        for _ in range(self.ITERATIONS):
            stores, share, _ = self.scenario()
            for artifact in ref.visible_artifacts(stores["a"], "a", "b", [share],
                                                  self.directory, NOW):
                for record in stores["a"]:
                    if record.artifact_id == artifact:
                        self.assertTrue(ref.record_visible(record, "a", "b", [share],
                                                           self.directory, NOW))

    def test_deleted_records_are_gone_for_everyone(self):
        for _ in range(self.ITERATIONS):
            stores, share, request = self.scenario()
            selection = ("metrics", frozenset(self.rng.sample(METRICS, 2)))
            remaining, removed = ref.apply_delete(stores["a"], selection)
            for viewer in ("a", "b"):
                got = ref.visible_records(remaining, "a", viewer, [share], self.directory,
                                          request, NOW)
                self.assertFalse(set(got) & set(removed))

    def test_insight_visible_implies_every_input_visible(self):
        for _ in range(self.ITERATIONS):
            stores, share, _ = self.scenario()
            cited_a = tuple(r.record_id for r in self.rng.sample(stores["a"], 1))
            cited_b = tuple(r.record_id for r in self.rng.sample(stores["b"], 1))
            insight = ref.Insight("i", (("a", cited_a), ("b", cited_b)))
            if ref.insight_visible(insight, "b", stores, [share], self.directory, NOW):
                for record in stores["a"]:
                    if record.record_id in cited_a:
                        self.assertTrue(ref.record_visible(record, "a", "b", [share],
                                                           self.directory, NOW))
            # The outsider never sees a finding built on family data.
            self.assertFalse(ref.insight_visible(insight, "c", stores, [share],
                                                 self.directory, NOW))


class ParserTests(unittest.TestCase):
    def test_duplicate_json_keys_rejected(self):
        with self.assertRaises(ValueError):
            ref.strict_json('{"a": 1, "a": 2}')

    def test_two_shares_for_one_audience_rejected(self):
        directory, stores, shares = world({})
        duplicate = shares + [replace(shares[0], share_id="dup")]
        with self.assertRaises(ValueError):
            ref.active_shares(duplicate, directory, "parent_a", "parent_b", NOW)

    def test_one_input_per_owner(self):
        with self.assertRaises(ValueError):
            ref.Insight.parse({"insight_id": "i", "inputs": [
                {"owner": "a", "record_ids": ["x"]}, {"owner": "a", "record_ids": ["y"]}]})


if __name__ == "__main__":
    unittest.main()
