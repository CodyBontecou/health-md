use super::*;
use healthmd_protocol::{
    models::{ExportAccepted, TransferSession},
    transfer::request_fingerprint,
};
use serde_json::{Value, json};

fn fixture(mode: &str) -> Value {
    let mut value: Value = serde_json::from_str(include_str!(
        "../tests/fixtures/export-history-direct-job-v1.json"
    ))
    .unwrap();
    value["authenticatedPeer"] = value["accepted"]["peerBinding"].clone();
    value["partitionTargetBytes"] = value["session"]["partitionTargetBytes"].clone();
    value["historyVersion"] = json!(1);
    value["mode"] = json!(mode);
    if mode == "file" {
        value["request"]
            .as_object_mut()
            .unwrap()
            .remove("rawProfile");
        value["request"]["responseMode"] = json!("write_files");
        value["request"]["destination"] = json!({"rootPath":"/synthetic"});
    }
    let fingerprint =
        request_fingerprint(&serde_json::from_value(value["request"].clone()).unwrap()).unwrap();
    value["session"]["requestFingerprint"] = json!(fingerprint);
    value["accepted"]["historyObservation"]["request_binding_sha256"] = json!(fingerprint.sha256);
    value
}

fn observe(name: &str, value: Value, expected: &str) -> Value {
    let mode = value["mode"].as_str().unwrap();
    let request: ExportRequest = serde_json::from_value(value["request"].clone()).unwrap();
    let accepted: Option<ExportAccepted> =
        serde_json::from_value(value["accepted"].clone()).unwrap();
    let session: TransferSession = serde_json::from_value(value["session"].clone()).unwrap();
    let peer = serde_json::from_value(value["authenticatedPeer"].clone()).unwrap();
    let target = value["partitionTargetBytes"].as_i64().unwrap();
    let history = serde_json::from_value(value["historyVersion"].clone()).unwrap();
    let result = (|| {
        if let Some(accepted) = &accepted {
            validate_v1_export_acceptance(&request, accepted, &peer, history)?;
        }
        let accepted = v1_transfer_acceptance(accepted.as_ref(), &session, target)?;
        if mode == "raw" {
            crate::raw_receiver::validate_prepare(&request, accepted, &session)
        } else {
            crate::file_receiver::validate_file_session(&request, accepted, &session)
        }
    })();
    let verdict = match result {
        Ok(()) => "admitted",
        Err(ClientError::UnexpectedMessage) => "unexpected_message",
        Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
        Err(error) => panic!("unexpected native result: {error:?}"),
    };
    assert_eq!(verdict, expected, "{name}");

    let mut request_value = serde_json::to_value(&request).unwrap();
    request_value["fingerprint"] = json!(request_fingerprint(&request).unwrap().sha256);
    let mut session_value = serde_json::to_value(&session).unwrap();
    session_value["partitionTargetBytes"] = json!(session.partition_target_bytes.to_string());
    let zone = accepted
        .as_ref()
        .map(|value| value.source_time_zone_identifier.as_str());
    let timezone = zone.and_then(|value| value.parse::<chrono_tz::Tz>().ok());
    let mut owner_dates = serde_json::Map::new();
    if let Some((observation, timezone)) = accepted
        .as_ref()
        .and_then(|value| value.history_observation.as_ref())
        .zip(timezone)
    {
        let fields = serde_json::to_value(observation).unwrap();
        for field in ["requested_start", "requested_end"] {
            let instant = fields[field].as_str().unwrap();
            if let Ok(timestamp) = chrono::DateTime::parse_from_rfc3339(instant) {
                owner_dates.insert(
                    instant.into(),
                    json!(
                        timestamp
                            .with_timezone(&timezone)
                            .format("%Y-%m-%d")
                            .to_string()
                    ),
                );
            }
        }
    }
    json!({
        "name":name, "expected":verdict,
        "input":{"mode":mode, "request":request_value, "accepted":accepted, "session":session_value,
            "authenticatedPeer":value["authenticatedPeer"], "historyVersion":history,
            "partitionTargetBytes":target.to_string()},
        "calendar":{"zone":zone,"recognized":timezone.is_some(),"ownerDates":owner_dates},
    })
}

#[test]
fn synthetic_direct_v1_session_binding_oracle() {
    let mut cases = Vec::new();
    for mode in ["raw", "file"] {
        let base = fixture(mode);
        let mut add = |label: &str, expected: &str, value: Value| {
            cases.push(observe(&format!("{mode}-{label}"), value, expected));
        };
        add("bound-history", "admitted", base.clone());
        for (name, pointer, change, expected) in [
            (
                "no-acceptance",
                "/accepted",
                Value::Null,
                "unexpected_message",
            ),
            (
                "accepted-job-crossed",
                "/accepted/jobID",
                json!(Uuid::nil()),
                "unexpected_message",
            ),
            (
                "wrong-authenticated-source",
                "/authenticatedPeer/sourceInstallationID",
                json!(Uuid::nil()),
                "unexpected_message",
            ),
            (
                "wrong-authenticated-destination",
                "/authenticatedPeer/destinationInstallationID",
                json!(Uuid::nil()),
                "unexpected_message",
            ),
            (
                "missing-history-negotiation",
                "/historyVersion",
                Value::Null,
                "unexpected_message",
            ),
            (
                "future-history-negotiation",
                "/historyVersion",
                json!(2),
                "unexpected_message",
            ),
            (
                "empty-dates",
                "/accepted/resolvedDateIdentifiers",
                json!([]),
                "unexpected_message",
            ),
            (
                "crossed-target",
                "/session/partitionTargetBytes",
                json!(64 * 1024 * 1024),
                "unexpected_message",
            ),
            (
                "session-job-crossed",
                "/session/jobID",
                json!(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "session-source-crossed",
                "/session/peerBinding/sourceInstallationID",
                json!(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "session-destination-crossed",
                "/session/peerBinding/destinationInstallationID",
                json!(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "fingerprint-version",
                "/session/requestFingerprint/version",
                json!(2),
                "invalid_transfer",
            ),
            (
                "fingerprint-crossed",
                "/session/requestFingerprint/sha256",
                json!("0".repeat(64)),
                "invalid_transfer",
            ),
            (
                "history-operation-crossed",
                "/accepted/historyObservation/operation_id",
                json!(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "history-source-crossed",
                "/accepted/historyObservation/source_installation_id",
                json!(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "history-destination-crossed",
                "/accepted/historyObservation/destination_installation_id",
                json!(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "history-start-day-crossed",
                "/accepted/historyObservation/requested_start",
                json!("2026-01-01T03:59:59.000000000Z"),
                "invalid_transfer",
            ),
            (
                "history-end-day-crossed",
                "/accepted/historyObservation/requested_end",
                json!("2026-10-23T03:59:59.000000000Z"),
                "invalid_transfer",
            ),
            (
                "history-all-available-crossed",
                "/accepted/historyObservation/all_available",
                json!(false),
                "invalid_transfer",
            ),
            (
                "history-zone-crossed",
                "/accepted/sourceTimeZoneIdentifier",
                json!("UTC"),
                "invalid_transfer",
            ),
            (
                "missing-resolved-selection",
                "/accepted/resolvedCanonicalSelection",
                Value::Null,
                "invalid_transfer",
            ),
            (
                "crossed-resolved-metrics",
                "/accepted/resolvedCanonicalSelection/metricIDs",
                json!(["steps"]),
                "invalid_transfer",
            ),
            (
                "same-resolved-metrics-reordered",
                "/accepted/resolvedCanonicalSelection/metricIDs",
                json!(["steps", "activeEnergy"]),
                "admitted",
            ),
            (
                "unknown-zone",
                "/accepted/sourceTimeZoneIdentifier",
                json!("Synthetic/None"),
                "invalid_transfer",
            ),
            (
                "blank-name",
                "/accepted/sourceDeviceName",
                json!("\u{00a0}\u{202f}"),
                "invalid_transfer",
            ),
            (
                "c1-control-name",
                "/accepted/sourceDeviceName",
                json!("fixture\u{0085}name"),
                "invalid_transfer",
            ),
            (
                "exact-128-name-bytes",
                "/accepted/sourceDeviceName",
                json!("🧪".repeat(32)),
                "admitted",
            ),
            (
                "oversized-name",
                "/accepted/sourceDeviceName",
                json!("🧪".repeat(33)),
                "invalid_transfer",
            ),
            (
                "duplicate-dates",
                "/accepted/resolvedDateIdentifiers",
                json!(["2026-01-01", "2026-01-01"]),
                "invalid_transfer",
            ),
            (
                "reversed-dates",
                "/accepted/resolvedDateIdentifiers",
                json!(["2026-10-23", "2026-01-01"]),
                "invalid_transfer",
            ),
            (
                "invalid-calendar-date",
                "/accepted/resolvedDateIdentifiers",
                json!(["2026-02-29"]),
                "invalid_transfer",
            ),
        ] {
            let mut changed = base.clone();
            *changed.pointer_mut(pointer).unwrap() = change;
            add(name, expected, changed);
        }
        let mut no_history_peers = base.clone();
        let observation = no_history_peers["accepted"]["historyObservation"]
            .as_object_mut()
            .unwrap();
        observation.remove("source_installation_id");
        observation.remove("destination_installation_id");
        add("unbound-history", "invalid_transfer", no_history_peers);

        let mut exact_history = base.clone();
        exact_history["request"]["dateSelection"] =
            json!({"exact":{"start":"2026-10-22","end":"2026-10-23"}});
        exact_history["accepted"]["resolvedDateIdentifiers"] = json!(["2026-10-22", "2026-10-23"]);
        exact_history["accepted"]["historyObservation"]["requested_start"] =
            json!("2026-10-22T04:00:00.000000000Z");
        exact_history["accepted"]["historyObservation"]["all_available"] = json!(false);
        let fingerprint =
            request_fingerprint(&serde_json::from_value(exact_history["request"].clone()).unwrap())
                .unwrap();
        exact_history["session"]["requestFingerprint"] = json!(fingerprint);
        exact_history["accepted"]["historyObservation"]["request_binding_sha256"] =
            json!(fingerprint.sha256);
        add(
            "exact-history-owner-dates",
            "admitted",
            exact_history.clone(),
        );
        exact_history["accepted"]["historyObservation"]["range_semantics"] =
            json!("exact_interval");
        add(
            "history-exact-interval-in-place-of-owner-dates",
            "invalid_transfer",
            exact_history,
        );

        let mut legacy = base.clone();
        legacy["accepted"]
            .as_object_mut()
            .unwrap()
            .remove("historyObservation");
        legacy["historyVersion"] = Value::Null;
        add("legacy-no-history", "admitted", legacy.clone());
        let mut crossed_mode = legacy.clone();
        crossed_mode["mode"] = json!(if mode == "raw" { "file" } else { "raw" });
        add("request-mode-crossed", "invalid_transfer", crossed_mode);
        let mut crossed_raw_profile = legacy.clone();
        if mode == "raw" {
            crossed_raw_profile["request"]
                .as_object_mut()
                .unwrap()
                .remove("rawProfile");
        } else {
            crossed_raw_profile["request"]["rawProfile"] = json!("canonical_source_records_v1");
        }
        let fingerprint = request_fingerprint(
            &serde_json::from_value(crossed_raw_profile["request"].clone()).unwrap(),
        )
        .unwrap();
        crossed_raw_profile["session"]["requestFingerprint"] = json!(fingerprint);
        add(
            "raw-profile-crossed",
            "invalid_transfer",
            crossed_raw_profile,
        );

        let mut unusual_date = legacy.clone();
        unusual_date["accepted"]["resolvedDateIdentifiers"] = json!([" 2026-1-01"]);
        add(
            "raw-legacy-date-spelling",
            if mode == "raw" {
                "admitted"
            } else {
                "invalid_transfer"
            },
            unusual_date,
        );

        let mut exact = legacy.clone();
        exact["request"]["dateSelection"] =
            json!({"exact":{"start":"2028-02-28","end":"2028-03-01"}});
        exact["session"]["requestFingerprint"] = json!(
            request_fingerprint(&serde_json::from_value(exact["request"].clone()).unwrap())
                .unwrap()
        );
        exact["accepted"]["resolvedDateIdentifiers"] =
            json!(["2028-02-28", "2028-02-29", "2028-03-01"]);
        add("exact-leap-day", "admitted", exact.clone());
        exact["accepted"]["resolvedDateIdentifiers"] = json!(["2028-02-28", "2028-03-01"]);
        add("exact-gap", "unexpected_message", exact);

        for number in [i64::MIN, i64::MAX] {
            let mut bound = legacy.clone();
            bound["partitionTargetBytes"] = json!(number);
            bound["session"]["partitionTargetBytes"] = json!(number);
            add(&format!("signed-target-{number}"), "admitted", bound);
        }
        let mut typed_compatibility = legacy;
        typed_compatibility["session"]["protocolVersion"] = json!(2);
        add(
            "incumbent-decoded-session-version",
            "admitted",
            typed_compatibility,
        );
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_SESSION_BINDING_ORACLE") {
        let output = fs::File::create_new(path).unwrap();
        serde_json::to_writer(output, &cases).unwrap();
    }
}
