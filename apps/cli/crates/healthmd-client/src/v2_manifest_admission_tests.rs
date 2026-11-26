use super::*;
use manifest_admission_witness::capture;
use tests::{
    GeneratedFileProjectionRunner, android_raw_snapshot_transfer_is_durable_and_validated,
    check_generated_file_transfer,
};
use v2::{ArtifactSchema, DateSelection, ExportProduct, RawSnapshotFormat, ResolvedRange};

type Trace = Vec<(Value, Value)>;

pub(super) fn seed() -> (ArtifactManifest, ReceiverJournal) {
    let now = Utc::now();
    let job_id = Uuid::from_u128(1);
    let source = Uuid::from_u128(2);
    let range = ResolvedRange {
        start_date: "2028-02-28".into(),
        end_date: "2028-03-01".into(),
        time_zone_id: "America/Los_Angeles".into(),
    };
    let request = v2::ExportRequest {
        job_id,
        created_at: now,
        expires_at: now + chrono::Duration::days(7),
        source_installation_id: source,
        date_selection: DateSelection::Exact {
            start_date: range.start_date.clone(),
            end_date: range.end_date.clone(),
        },
        product: ExportProduct::GeneratedFilesV1 {
            settings_policy: v2::SettingsPolicy::SavedDeviceSettings,
            profile_reference: None,
        },
        destination: Some(v2::DestinationBinding {
            binding_sha256: "1".repeat(64),
            display_name: "Synthetic".into(),
        }),
    };
    let peer_binding = v2::PeerBinding {
        source_installation_id: source,
        destination_installation_id: Uuid::from_u128(3),
    };
    let fingerprint = v2::request_fingerprint(&request).unwrap();
    let accepted = v2::ExportAccepted {
        job_id,
        accepted_at: now,
        peer_binding: peer_binding.clone(),
        product_id: ProductId::GeneratedFilesV1,
        resolved_range: range,
        provider_id: None,
        settings_snapshot_sha256: Some("2".repeat(64)),
        request_fingerprint: fingerprint.clone(),
    };
    let session = TransferSession {
        session_id: Uuid::from_u128(4),
        job_id,
        request_fingerprint: fingerprint,
        peer_binding,
        partition_target_bytes: 32 * 1024 * 1024,
        created_at: now,
    };
    let journal = ReceiverJournal {
        version: JOURNAL_VERSION,
        scoped_daily_note_version: Some(1),
        skipped_notes: BTreeSet::new(),
        request,
        accepted,
        session,
        manifests: BTreeMap::new(),
        committed_partitions: Vec::new(),
        commit_plans: BTreeMap::new(),
        updated_at: now,
    };
    let manifest = ArtifactManifest {
        job_id,
        artifact_id: Uuid::from_u128(5),
        kind: ArtifactKind::GeneratedFile,
        schema: ArtifactSchema {
            id: "healthmd.generated-files".into(),
            major: 1,
        },
        media_type: "text/markdown; charset=utf-8".into(),
        byte_count: 1,
        sha256: "a".repeat(64),
        logical_checksum_sha256: None,
        relative_path: Some("Café/note.MD".into()),
        write_mode: Some(v2::FileWriteMode::MergeMarkdownPreservingPreamble),
        scoped_note_policy: Some(healthmd_protocol::notes::ScopedDailyNotePolicy {
            version: 1,
            record_profile: "android-frozen-v4".into(),
            owner_date: "2028-02-29".into(),
            calendar_timezone: journal.accepted.resolved_range.time_zone_id.clone(),
            create_if_missing: false,
            inject_sections: true,
        }),
        snapshot_status: None,
        provider_id: None,
    };
    (manifest, journal)
}

fn matrix() -> Trace {
    let (_, trace) = capture(|| {
        let (m, j) = seed();
        let verify =
            |m: &ArtifactManifest, j: Option<&ReceiverJournal>, expected: Option<&str>| match (
                admit_manifest(m, j),
                expected,
            ) {
                (Ok(()), None) => {}
                (Err(ClientError::InvalidTransfer(reason)), Some(expected)) => {
                    assert_eq!(reason, expected)
                }
                (result, expected) => panic!("{result:?} does not match {expected:?}"),
            };
        let structural = "artifact manifest is invalid";
        let note_shape = "scoped note policy is incompatible with artifact";
        let note_authority = "scoped note policy does not match accepted authority";
        let incompatible = "artifact manifest changed or is incompatible";
        verify(&m, Some(&j), None);
        verify(&m, None, Some("v2 receiver is not prepared"));
        for (change, expected) in [
            ("zero", structural),
            ("nil", structural),
            ("hash-newline", structural),
            ("utf8-length", structural),
            ("bad-sha", structural),
            ("major", "generated-file artifact manifest is invalid"),
            ("missing-profile", "negotiated note manifest has no policy"),
            ("crossed-platform", note_authority),
            ("owner-range", note_authority),
            ("wrong-zone", note_authority),
            ("invalid-zone", note_shape),
            ("invalid-date", note_shape),
            ("year-zero", note_shape),
            ("too-large-note", note_shape),
            ("bad-extension", note_shape),
            ("extension-newline", note_shape),
            ("logical", incompatible),
            ("job", incompatible),
            ("traversal", "generated relative path is invalid"),
            ("reserved", "generated relative path is invalid"),
        ] {
            let mut test = m.clone();
            let note = test.scoped_note_policy.as_mut().unwrap();
            match change {
                "zero" => test.byte_count = 0,
                "nil" => test.artifact_id = Uuid::nil(),
                "hash-newline" => test.sha256.push('\n'),
                "utf8-length" => test.provider_id = Some("é".repeat(65)),
                "bad-sha" => test.sha256 = "W".repeat(64),
                "major" => test.schema.major = 2,
                "missing-profile" => test.scoped_note_policy = None,
                "crossed-platform" => note.record_profile = "apple-v8".into(),
                "owner-range" => note.owner_date = "2028-03-02".into(),
                "wrong-zone" => note.calendar_timezone = "UTC".into(),
                "invalid-zone" => note.calendar_timezone = "Synthetic/Unknown".into(),
                "invalid-date" => note.owner_date = "2027-02-29".into(),
                "year-zero" => note.owner_date = "0000-02-29".into(),
                "too-large-note" => test.byte_count = MAXIMUM_SCOPED_NOTE_BYTES + 1,
                "bad-extension" => test.relative_path = Some("daily.mdx".into()),
                "extension-newline" => test.relative_path = Some("daily.md\n".into()),
                "logical" => test.logical_checksum_sha256 = Some("f".repeat(64)),
                "job" => test.job_id = Uuid::from_u128(10),
                "traversal" => test.relative_path = Some("../daily.md".into()),
                "reserved" => test.relative_path = Some("aux/daily.md".into()),
                _ => unreachable!(),
            }
            verify(&test, Some(&j), Some(expected));
        }

        let mut requested_range = j.clone();
        requested_range.accepted.resolved_range.end_date = "2028-03-02".into();
        verify(
            &m,
            Some(&requested_range),
            Some("scoped note range does not match request"),
        );
        requested_range.request.date_selection = DateSelection::AllAvailable;
        verify(&m, Some(&requested_range), None);

        let mut saved = j.clone();
        saved.manifests.insert(m.artifact_id, m.clone());
        verify(&m, Some(&saved), None);
        let mut changed = m.clone();
        changed.scoped_note_policy.as_mut().unwrap().inject_sections = false;
        verify(&changed, Some(&saved), Some(incompatible));

        let mut unrelated = m.clone();
        unrelated.artifact_id = Uuid::from_u128(6);
        for relative in ["CAFE\u{301}/NOTE.md", "cafe\u{301}"] {
            unrelated.relative_path = Some(relative.into());
            let mut collision = j.clone();
            collision
                .manifests
                .insert(unrelated.artifact_id, unrelated.clone());
            verify(
                &m,
                Some(&collision),
                Some("generated artifact destination collision"),
            );
        }
        unrelated.relative_path = Some("other.md".into());
        for (bytes, result) in [
            (crate::limits::MAXIMUM_JOB_BYTES - 1, None),
            (
                crate::limits::MAXIMUM_JOB_BYTES,
                Some("direct transfer exceeds the per-job byte limit"),
            ),
            (u64::MAX, Some("artifact manifest byte total overflow")),
        ] {
            let mut total = j.clone();
            unrelated.byte_count = bytes;
            total
                .manifests
                .insert(unrelated.artifact_id, unrelated.clone());
            verify(&m, Some(&total), result);
        }

        let mut full = j.clone();
        for id in 100..4196 {
            unrelated.artifact_id = Uuid::from_u128(id);
            unrelated.relative_path = Some(format!("manifest-{id}.md"));
            unrelated.byte_count = 1;
            full.manifests
                .insert(unrelated.artifact_id, unrelated.clone());
        }
        verify(&m, Some(&full), Some(incompatible));
        let mut last = full.manifests.pop_last().unwrap().1;
        last.artifact_id = m.artifact_id;
        last.relative_path = m.relative_path.clone();
        full.manifests.insert(m.artifact_id, last.clone());
        verify(&last, Some(&full), None);

        let mut raw = m.clone();
        raw.kind = ArtifactKind::RawSnapshot;
        raw.schema.id = "healthmd.raw-snapshot".into();
        raw.scoped_note_policy = None;
        raw.relative_path = None;
        raw.write_mode = None;
        raw.provider_id = Some("health_connect".into());
        raw.logical_checksum_sha256 = Some("c".repeat(64));
        raw.snapshot_status = Some("PARTIAL".into());
        raw.media_type = "application/x-ndjson".into();
        verify(&raw, Some(&j), Some(incompatible));
        let mut raw_journal = j.clone();
        raw_journal.scoped_daily_note_version = None;
        raw_journal.request.product = ExportProduct::AndroidProviderNativeSnapshotV1 {
            provider_id: "health_connect".into(),
            format: RawSnapshotFormat::Ndjson,
            scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
            include_exercise_routes: false,
        };
        raw_journal.accepted.provider_id = Some("health_connect".into());
        verify(&raw, Some(&raw_journal), None);
        let mut different_provider = raw_journal.clone();
        different_provider.accepted.provider_id = Some("different-synthetic-provider".into());
        verify(&raw, Some(&different_provider), Some(incompatible));
        let mut occupied = raw_journal.clone();
        let mut other = raw.clone();
        other.artifact_id = Uuid::from_u128(42);
        occupied.manifests.insert(other.artifact_id, other);
        verify(&raw, Some(&occupied), Some(incompatible));

        raw.media_type = "application/vnd.healthmd.raw-snapshot+json".into();
        verify(&raw, Some(&raw_journal), Some(incompatible));
        raw.media_type = "application/x-ndjson".into();
        raw.provider_id = None;
        verify(
            &raw,
            Some(&raw_journal),
            Some("raw snapshot artifact manifest is invalid"),
        );
        raw.kind = ArtifactKind::DailyRecords;
        raw.schema.id = "healthmd.health_data".into();
        raw.schema.major = 4;
        verify(&raw, Some(&j), Some(incompatible));
        let mut daily = j.clone();
        daily.request.product = ExportProduct::AndroidDailyRecordsV1 {
            metric_ids: Vec::new(),
            field_pointers: Vec::new(),
        };
        verify(&raw, Some(&daily), Some(incompatible));
        raw.schema.major = 3;
        verify(
            &raw,
            Some(&j),
            Some("daily-record artifact manifest is invalid"),
        );
    });
    trace
}

fn live() -> Trace {
    let (_, trace) = capture(|| {
        check_generated_file_transfer(false, crate::test_support::NoteCase::Legacy).unwrap();
        check_generated_file_transfer(true, crate::test_support::NoteCase::Existing).unwrap();
        android_raw_snapshot_transfer_is_durable_and_validated();
    });
    assert!(trace.iter().any(|(_, v)| v["action"] == "admit"));
    assert!(
        trace
            .iter()
            .any(|(_, v)| v["reason"] == "generated artifact destination collision")
    );
    assert!(
        trace
            .iter()
            .any(|(_, v)| v["reason"] == "scoped note range does not match request")
    );
    trace
}

fn frame(trace: Trace) -> (Value, Value) {
    let (checks, actions): (Vec<_>, Vec<_>) = trace.into_iter().unzip();
    (
        json!({"version":1,"role":"direct_v2_manifest_admission_compare","checks":checks}),
        json!({"actions":actions}),
    )
}

#[test]
fn native_v2_manifest_admission_covers_pre_destination_policy() {
    let matrix = matrix();
    let live = live();
    assert!(matrix.len() >= 40 && live.len() >= 12);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V2_MANIFEST_ADMISSION_ORACLE") {
        let rows: Vec<_> = [matrix, live]
            .into_iter()
            .zip(["matrix", "receiver"])
            .map(|(trace, name)| {
                let (frame, expected) = frame(trace);
                json!({"name":name,"frame":frame,"expected":expected})
            })
            .collect();
        fs::write(path, serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
    }
}

async fn compare(runner: &GeneratedFileProjectionRunner, matched: bool) {
    for trace in [matrix(), live()] {
        let (input, expected) = frame(trace);
        let response = runner
            .replay_synthetic_direct_control_frames(
                vec![input],
                tokio::time::Instant::now() + std::time::Duration::from_secs(30),
            )
            .await;
        if matched {
            assert_eq!(response.unwrap(), expected);
        } else {
            assert!(response.is_err());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires a sealed synthetic manifest admission witness"]
async fn sealed_native_v2_manifest_admission_preserves_fallback() {
    let bundle = PathBuf::from(std::env::var_os("HEALTHMD_WAKE_TEST_BUNDLE").unwrap());
    let pin = std::env::var("HEALTHMD_WAKE_TEST_BUNDLE_PIN").unwrap();
    let runner = GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &pin).unwrap();
    compare(&runner, true).await;
    assert!(matches!(
        GeneratedFileProjectionRunner::from_installed_bundle(&bundle, &"0".repeat(64)),
        Err(ClientError::UnexpectedMessage),
    ));
    assert!(live().len() >= 12);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[tokio::test]
#[ignore = "requires a protected Windows manifest admission witness"]
async fn windows_native_v2_manifest_admission_preserves_fallback() {
    let slot = PathBuf::from(std::env::var_os("HEALTHMD_TEST_WINDOWS_GENERATED_SLOT").unwrap());
    let archive = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_ARCHIVE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_WINDOWS_GENERATED_MANIFEST").unwrap();
    for (pin, matched) in [(pin, true), ("0".repeat(64), false)] {
        let runner =
            GeneratedFileProjectionRunner::from_installed_slot(&slot, &archive, &pin).unwrap();
        compare(&runner, matched).await;
    }
}
