use base64::{Engine as _, engine::general_purpose::STANDARD};
use chrono::{TimeZone as _, Utc};
use healthmd_protocol::{
    crypto,
    encoding::{SwiftUuid, canonical_json},
    foundation::{
        ProtocolFoundationError, apple_v1_request_fingerprint, canonicalize_apple_v1_message,
    },
    models::{
        CanonicalSelection, DateSelection, DetailLevel, ExactDateSelection, ExportRequest,
        ResponseMode, SettingsPolicy, TransferChunk,
    },
    transfer::{encode_binary_chunk, request_fingerprint, sha256_hex},
    wire::{DirectMessage, RawProfile, SyncPacket, Unlabeled},
};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Deserialize)]
struct SwiftVectors {
    pairing_verifier_hex: String,
    pairing_packet_json_base64: String,
    request_json_base64: String,
    request_message_json_base64: String,
    request_fingerprint: String,
    binary_frame_base64: String,
}

fn vectors() -> SwiftVectors {
    serde_json::from_str(include_str!("fixtures/swift-direct-v1.json")).unwrap()
}

fn request() -> ExportRequest {
    ExportRequest {
        protocol_version: 1,
        job_id: SwiftUuid(Uuid::parse_str("00000000-0000-4000-8000-000000000001").unwrap()),
        created_at: Utc.timestamp_opt(1_700_000_000, 0).unwrap(),
        date_selection: DateSelection::Exact(ExactDateSelection {
            start: "2026-07-01".into(),
            end: "2026-07-07".into(),
        }),
        settings_policy: SettingsPolicy::RequestedDatesOnly,
        profile_reference: None,
        response_mode: ResponseMode::RawJson,
        raw_profile: Some(RawProfile::HealthDataProjection),
        canonical_selection: Some(CanonicalSelection {
            metric_ids: vec!["sleep_total".into()],
            categories: vec!["Sleep".into()],
            source_ids: vec!["apple_health".into()],
            object_paths: vec!["/sleep".into()],
            field_pointers: Vec::new(),
            all_metrics: false,
            detail_level: DetailLevel::Summary,
        }),
        destination: None,
    }
}

#[test]
fn rust_matches_swift_pairing_proof_and_decodes_packet() {
    let fixture = vectors();
    let client_id = Uuid::parse_str("abcdefab-cdef-4abc-8def-abcdefabcdef").unwrap();
    let proof = crypto::pairing_verifier("123 456", client_id, &[7; 32], &[9; 32]);
    assert_eq!(hex(&proof), fixture.pairing_verifier_hex);

    let swift_packet = STANDARD.decode(fixture.pairing_packet_json_base64).unwrap();
    assert!(matches!(
        serde_json::from_slice::<SyncPacket>(&swift_packet).unwrap(),
        SyncPacket::PairingRequest(_)
    ));
}

#[test]
fn rust_canonical_request_and_fingerprint_match_swift() {
    let fixture = vectors();
    let request = request();
    assert_eq!(
        canonical_json(&request).unwrap(),
        STANDARD.decode(fixture.request_json_base64).unwrap()
    );
    assert_eq!(
        request_fingerprint(&request).unwrap().sha256,
        fixture.request_fingerprint
    );
    assert_eq!(
        canonical_json(&DirectMessage::ExportRequest(Unlabeled::from(request))).unwrap(),
        STANDARD
            .decode(fixture.request_message_json_base64)
            .unwrap()
    );
}

#[test]
fn protocol_foundation_accepts_only_the_exact_swift_request_and_preserves_message_bytes() {
    let fixture = vectors();
    let request_bytes = STANDARD.decode(&fixture.request_json_base64).unwrap();
    assert_eq!(
        apple_v1_request_fingerprint(&request_bytes).unwrap(),
        fixture.request_fingerprint
    );

    let message_bytes = STANDARD
        .decode(&fixture.request_message_json_base64)
        .unwrap();
    assert_eq!(
        canonicalize_apple_v1_message(&message_bytes).unwrap(),
        message_bytes
    );
    let mut unknown_message: serde_json::Value = serde_json::from_slice(&message_bytes).unwrap();
    unknown_message["exportRequest"]["_0"]["unknownHealthFreeField"] = serde_json::json!(true);
    assert_eq!(
        canonicalize_apple_v1_message(&canonical_json(&unknown_message).unwrap()),
        Err(ProtocolFoundationError::UnknownField)
    );

    let mut noncanonical = b" ".to_vec();
    noncanonical.extend_from_slice(&request_bytes);
    assert_eq!(
        apple_v1_request_fingerprint(&noncanonical),
        Err(ProtocolFoundationError::NonCanonicalJson)
    );

    let mut unknown: serde_json::Value = serde_json::from_slice(&request_bytes).unwrap();
    unknown["unknownHealthFreeField"] = serde_json::json!(true);
    assert_eq!(
        apple_v1_request_fingerprint(&canonical_json(&unknown).unwrap()),
        Err(ProtocolFoundationError::UnknownField)
    );

    let mut wrong_version: serde_json::Value = serde_json::from_slice(&request_bytes).unwrap();
    wrong_version["protocolVersion"] = serde_json::json!(2);
    assert_eq!(
        apple_v1_request_fingerprint(&canonical_json(&wrong_version).unwrap()),
        Err(ProtocolFoundationError::UnsupportedProtocolVersion)
    );
}

#[test]
fn rust_binary_frame_matches_swift_byte_for_byte() {
    let fixture = vectors();
    let data = vec![0xab; 32];
    let chunk = TransferChunk {
        transfer_id: SwiftUuid(Uuid::parse_str("11111111-2222-4333-8444-555555555555").unwrap()),
        sequence: 1,
        sha256: sha256_hex(&data),
        data,
    };
    assert_eq!(
        encode_binary_chunk(&chunk).unwrap(),
        STANDARD.decode(fixture.binary_frame_base64).unwrap()
    );
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut output, byte| {
        write!(output, "{byte:02x}").expect("writing to a string succeeds");
        output
    })
}

#[test]
fn synthetic_direct_v1_transfer_negotiation_oracle() {
    use healthmd_protocol::{transfer::negotiate_transfer, wire::TransferCapabilities};
    use serde_json::json;

    let current = TransferCapabilities::default();
    let policy = |minimum, preferred, maximum, window| TransferCapabilities {
        minimum_partition_bytes: minimum,
        preferred_partition_bytes: preferred,
        maximum_partition_bytes: maximum,
        maximum_in_flight_chunks: window,
        ..current.clone()
    };
    let versions = |protocol_versions, binary_frame_versions| TransferCapabilities {
        protocol_versions,
        binary_frame_versions,
        ..current.clone()
    };
    let offers = [
        current.clone(),
        versions(vec![], vec![1]),
        versions(vec![1], vec![]),
        versions(vec![2, 1, 3, 3], vec![2, 1, 4]),
        versions(vec![5, 3, 1], vec![4, 6]),
        versions(vec![-1, i32::MIN], vec![-2, 0]),
        versions(vec![i32::MIN, i32::MAX], vec![0, i32::MAX]),
        policy(32 << 20, 32 << 20, 32 << 20, 0),
        policy(56 << 20, 0, 64 << 20, 9),
        policy(0, i64::MAX, 50 << 20, i32::MAX),
        policy(64 << 20, 0, 63 << 20, i32::MIN),
        policy(0, 0, 0, 8),
        policy(i64::MIN, i64::MIN, i64::MIN, -1),
        policy(i64::MIN, i64::MIN + 1, i64::MIN + 1, 2),
        policy(i64::MAX - 2, i64::MAX - 1, i64::MAX, 1),
        policy(i64::MAX, i64::MIN, i64::MAX, 8),
        policy(
            9_007_199_254_740_991,
            9_007_199_254_740_993,
            9_007_199_254_740_997,
            4,
        ),
        policy(
            9_007_199_254_740_992,
            9_007_199_254_740_994,
            9_007_199_254_740_996,
            5,
        ),
    ];
    let projection = |offer: &TransferCapabilities| {
        json!({
            "protocolVersions": offer.protocol_versions,
            "binaryFrameVersions": offer.binary_frame_versions,
            "minimumPartitionBytes": offer.minimum_partition_bytes.to_string(),
            "preferredPartitionBytes": offer.preferred_partition_bytes.to_string(),
            "maximumPartitionBytes": offer.maximum_partition_bytes.to_string(),
            "maximumInFlightChunks": offer.maximum_in_flight_chunks,
        })
    };
    let mut cases = Vec::new();
    for local in &offers {
        for peer in &offers {
            let result = negotiate_transfer(local, peer);
            assert_eq!(result, negotiate_transfer(peer, local));
            cases.push(json!({
                "local": projection(local), "peer": projection(peer),
                "expected": result.map(|value| json!({
                    "protocolVersion": value.protocol_version,
                    "binaryFrameVersion": value.binary_frame_version,
                    "partitionTargetBytes": value.partition_target_bytes.to_string(),
                    "maximumInFlightChunks": value.maximum_in_flight_chunks,
                })),
            }));
        }
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_TRANSFER_ORACLE") {
        let output = std::fs::File::create_new(path).unwrap();
        serde_json::to_writer(output, &cases).unwrap();
    }
}

#[test]
fn synthetic_direct_v1_export_request_wire_oracle() {
    use healthmd_protocol::MAXIMUM_PACKET_BYTES;
    use serde_json::{Value, json};

    let canonical = canonical_json(&request()).unwrap();
    let reference: Value = serde_json::from_slice(&canonical).unwrap();
    let mut cases = Vec::new();
    let mut record = |label: &str, bytes: Vec<u8>, admitted: bool| {
        let mut envelope = br#"{"exportRequest":{"_0":"#.to_vec();
        envelope.extend_from_slice(&bytes);
        envelope.extend_from_slice(b"}}");
        let result = apple_v1_request_fingerprint(&bytes)
            .ok()
            .and_then(|fingerprint| {
                let wire = canonicalize_apple_v1_message(&envelope).ok()?;
                (wire == envelope)
                    .then(|| json!({"fingerprint": fingerprint, "wire": STANDARD.encode(wire)}))
            });
        assert_eq!(result.is_some(), admitted, "{label}");
        cases.push(json!({"name":label,"body":STANDARD.encode(bytes),"expected":result}));
    };

    record("swift-projection", canonical.clone(), true);
    let mut raw = reference.clone();
    raw.as_object_mut().unwrap().remove("canonicalSelection");
    raw["dateSelection"] = json!({"allAvailable":{}});
    raw["rawProfile"] = json!("canonical_source_records_v1");
    record("native-source-archive", canonical_json(&raw).unwrap(), true);
    let mut files = raw.clone();
    files.as_object_mut().unwrap().remove("rawProfile");
    files["responseMode"] = json!("write_files");
    files["settingsPolicy"] = json!("current_iphone_settings");
    files["destination"] = json!({"rootPath":"/synthetic/🧪/line\n\u{2028}/quote\""});
    record(
        "device-settings-file-and-unicode",
        canonical_json(&files).unwrap(),
        true,
    );
    files["settingsPolicy"] = json!("profile");
    files["profileReference"] = json!({"profileID":"fixture-lowercase-id","name":"β/β"});
    record("named-profile", canonical_json(&files).unwrap(), true);
    files["profileReference"]
        .as_object_mut()
        .unwrap()
        .remove("name");
    record("unnamed-profile", canonical_json(&files).unwrap(), true);
    raw["createdAt"] = json!("0000-02-29T23:59:60Z");
    raw["jobID"] = json!("ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF");
    record(
        "canonical-year-zero-leap-second",
        canonical_json(&raw).unwrap(),
        true,
    );
    let mut lossless = reference.clone();
    lossless["canonicalSelection"]["detailLevel"] = json!("lossless");
    lossless["canonicalSelection"]["fieldPointers"] = json!(["/one/~0a", "/two"]);
    record(
        "lossless-field-pointers",
        canonical_json(&lossless).unwrap(),
        true,
    );
    for (label, field, value) in [
        ("wrong-version", "protocolVersion", json!(2)),
        ("floating-version", "protocolVersion", json!(1.0)),
        (
            "lowercase-uuid",
            "jobID",
            json!("abcdefab-cdef-4abc-8def-abcdefabcdef"),
        ),
        (
            "bare-uuid",
            "jobID",
            json!("abcdefabcdef4abc8defabcdefabcdef"),
        ),
        (
            "utc-offset",
            "createdAt",
            json!("2023-11-14T22:13:20+00:00"),
        ),
        (
            "fractional-date",
            "createdAt",
            json!("2023-11-14T22:13:20.123Z"),
        ),
        (
            "invalid-calendar",
            "createdAt",
            json!("2026-02-29T00:00:00Z"),
        ),
        ("null-destination", "destination", Value::Null),
        ("null-profile", "profileReference", Value::Null),
        ("unknown-mode", "responseMode", json!("android_raw")),
        ("wrong-mode-type", "responseMode", json!(false)),
        ("android-id", "source_installation_id", json!("synthetic")),
        ("unknown-top-level-field", "unknown", json!(0)),
        (
            "crossed-date-enum",
            "dateSelection",
            json!({"type":"all_available"}),
        ),
        (
            "unknown-exact-field",
            "dateSelection",
            json!({"exact":{"start":"2026-07-01","end":"2026-07-07","unknown":true}}),
        ),
        (
            "unknown-profile-field",
            "profileReference",
            json!({"profileID":"synthetic","unknown":true}),
        ),
        (
            "null-profile-name",
            "profileReference",
            json!({"profileID":"synthetic","name":null}),
        ),
        (
            "null-nested-array",
            "canonicalSelection",
            json!({"metricIDs":null}),
        ),
    ] {
        let mut changed = reference.clone();
        changed[field] = value;
        record(label, canonical_json(&changed).unwrap(), false);
    }
    let mut changed = reference.clone();
    changed.as_object_mut().unwrap().remove("settingsPolicy");
    record(
        "missing-required-policy",
        canonical_json(&changed).unwrap(),
        false,
    );
    for (label, bytes) in [
        ("empty", vec![]),
        ("invalid-utf8", vec![0xff]),
        ("pretty", serde_json::to_vec_pretty(&reference).unwrap()),
        (
            "duplicate-key",
            [br#"{"protocolVersion":1,"#.as_slice(), &canonical[1..]].concat(),
        ),
        (
            "escaped-key",
            String::from_utf8(canonical.clone())
                .unwrap()
                .replacen("createdAt", "created\\u0041t", 1)
                .into_bytes(),
        ),
        ("trailing-newline", [canonical.as_slice(), b"\n"].concat()),
    ] {
        record(label, bytes, false);
    }

    // Body validation and complete control limits are independently observable.
    let mut maximum = files;
    let path_len = maximum["destination"]["rootPath"].as_str().unwrap().len();
    maximum["destination"]["rootPath"] = json!("");
    let empty_length = canonical_json(&maximum).unwrap().len();
    let overhead = br#"{"exportRequest":{"_0":"#.len() + 2;
    let capacity = MAXIMUM_PACKET_BYTES - overhead - empty_length;
    assert!(capacity > path_len);
    for excess in [0, 1] {
        maximum["destination"]["rootPath"] = json!("x".repeat(capacity + excess));
        let body = canonical_json(&maximum).unwrap();
        assert!(apple_v1_request_fingerprint(&body).is_ok());
        let wire = canonical_json(&json!({"exportRequest":{"_0":maximum}})).unwrap();
        assert_eq!(wire.len(), MAXIMUM_PACKET_BYTES + excess);
        assert_eq!(canonicalize_apple_v1_message(&wire).is_ok(), excess == 0);
    }

    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_EXPORT_WIRE_ORACLE") {
        let output = std::fs::File::create_new(path).unwrap();
        serde_json::to_writer(output, &cases).unwrap();
    }
}
