use super::*;

const SECOND_DATE: &str = "2026-01-02";
const SECOND_FILE: &str = "01234567-89ab-4cde-8fab-0123456789ab";

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Raw,
    File,
}

fn raw_document(date: &str, version: i64, archive: Value) -> String {
    let mut document =
        json!({"schema":"healthmd.health_data","schema_version":version,"date":date});
    if !archive.is_null() {
        document["healthkit_record_archive"] = archive;
    }
    serde_json::to_string(&document).unwrap()
}

fn archive(version: i64) -> Value {
    json!({"schema":"healthmd.healthkit_records","schema_version":version})
}

struct Fixture {
    _temp: TempDir,
    layout: StorageLayout,
    directory: std::path::PathBuf,
    journal: Value,
    mode: Mode,
    spools: serde_json::Map<String, Value>,
}

impl Fixture {
    fn new(mode: Mode, dates: &[&str]) -> Self {
        let temp = TempDir::new().unwrap();
        let (_, layout, session) = prepare_dates(&temp, mode == Mode::File, None, dates);
        let directory = layout
            .corpus_sessions_dir()
            .join(session.job_id.0.to_string());
        let path = directory.join(if mode == Mode::File {
            "file-journal.json"
        } else {
            "journal.json"
        });
        let journal = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        Self {
            _temp: temp,
            layout,
            directory,
            journal,
            mode,
            spools: Default::default(),
        }
    }

    fn manifest(&mut self, item: &str, bytes: i64, digest: Option<String>) {
        let job_id: SwiftUuid =
            serde_json::from_value(self.journal["session"]["jobID"].clone()).unwrap();
        let (key, manifest) = match self.mode {
            Mode::Raw => {
                let session: TransferSession =
                    serde_json::from_value(self.journal["session"].clone()).unwrap();
                let mut manifest = raw_manifest(&session, bytes, digest);
                manifest.date = item.into();
                (item.into(), json!(manifest))
            }
            Mode::File => {
                let id = SwiftUuid(Uuid::parse_str(item).unwrap());
                let key = serde_json::to_value(id)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_owned();
                (
                    key,
                    json!(FileManifest {
                        job_id,
                        file_id: id,
                        relative_path: format!("synthetic-{item}.txt"),
                        byte_count: bytes,
                        sha256: digest.unwrap(),
                        write_mode: FileWriteMode::Overwrite,
                        scoped_note_policy: None,
                    }),
                )
            }
        };
        self.journal["manifests"][key] = manifest;
    }

    fn partition(
        &mut self,
        index: i64,
        item: &str,
        offset: i64,
        count: i64,
        total: i64,
        final_segment: bool,
    ) {
        let mut value = descriptor(item, total, count);
        value.index = index;
        let segment = value.item_segment.as_mut().unwrap();
        segment.offset = offset;
        segment.is_final_segment = final_segment;
        self.journal["committedPartitions"]
            .as_array_mut()
            .unwrap()
            .push(json!(value));
    }

    fn spool(&mut self, index: i64, body: &str) {
        let prefix = if self.mode == Mode::File {
            "file-partition"
        } else {
            "partition"
        };
        fs::write(
            self.directory.join(format!("{prefix}-{index:08}.bin")),
            body,
        )
        .unwrap();
        self.spools.insert(index.to_string(), json!(body));
    }

    fn item(&mut self, index: i64, item: &str, body: &str) {
        let length = i64::try_from(body.len()).unwrap();
        self.manifest(item, length, Some(sha256_hex(body.as_bytes())));
        self.partition(index, item, 0, length, length, true);
        self.spool(index, body);
    }

    fn run(self, name: &str, expected: &str) -> Value {
        let raw = self.mode == Mode::Raw;
        let result = if raw {
            crate::raw_receiver::validate_synthetic_corpus(&self.layout, self.journal.clone())
        } else {
            crate::file_receiver::validate_synthetic_corpus(&self.layout, self.journal.clone())
        };
        let observation = match result {
            Ok(source_versions) => {
                json!({"status":"verified","sourceVersions":source_versions.into_iter().collect::<Vec<_>>()})
            }
            Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
            Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
            other => panic!("unexpected native corpus {name}: {other:?}"),
        };
        assert_eq!(observation["status"], expected, "{name}");

        let manifests = self.journal["manifests"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(key, value)| {
                let (count, hash) = if raw {
                    ("health_data_byte_count", "health_data_sha256")
                } else {
                    ("byteCount", "sha256")
                };
                let mut manifest =
                    json!({"itemID":key, "byteCount":value[count].as_i64().unwrap().to_string()});
                if value[hash].is_string() {
                    manifest["sha256"] = value[hash].clone();
                }
                manifest
            })
            .collect::<Vec<_>>();
        let partitions = self.journal["committedPartitions"].as_array().unwrap().iter().map(|value| {
            let part: TransferPartition = serde_json::from_value(value.clone()).unwrap();
            let mut projection = json!({"index":part.index.to_string(),"byteCount":part.byte_count.to_string()});
            if let Some(item) = part.item_segment {
                projection["itemSegment"] = json!({"itemID":item.item_id,"offset":item.offset.to_string(),
                    "itemByteCount":item.item_byte_count.to_string(),"isFinalSegment":item.is_final_segment});
            }
            projection
        }).collect::<Vec<_>>();
        let mut corpus = json!({"mode":if raw {"raw"} else {"file"}, "manifests":manifests,"partitions":partitions});
        if raw {
            corpus["resolvedDates"] = self.journal["accepted"]["resolvedDateIdentifiers"].clone();
            corpus["expectsArchive"] = json!(
                self.journal["request"]["rawProfile"] == "canonical_source_records_v1"
                    || self.journal["accepted"]["resolvedCanonicalSelection"]["detailLevel"]
                        == "lossless"
            );
        }
        json!({"name":name,"corpus":corpus,"spools":self.spools,"expected":observation})
    }
}

fn raw_cases(cases: &mut Vec<Value>) {
    const INVALID: &str = "invalid_transfer";
    for (name, document, policy, expected) in [
        (
            "raw-v7",
            raw_document(DATE, 7, Value::Null),
            None,
            "verified",
        ),
        (
            "raw-v8",
            raw_document(DATE, 8, Value::Null),
            None,
            "verified",
        ),
        (
            "raw-unsupported-version",
            raw_document(DATE, 11, Value::Null),
            None,
            INVALID,
        ),
        (
            "raw-crossed-date",
            raw_document(SECOND_DATE, 8, Value::Null),
            None,
            INVALID,
        ),
        (
            "raw-missing-archive",
            raw_document(DATE, 8, Value::Null),
            Some("canonical"),
            INVALID,
        ),
        (
            "raw-unrequested-archive",
            raw_document(DATE, 8, archive(1)),
            None,
            INVALID,
        ),
        (
            "raw-canonical-archive",
            raw_document(DATE, 8, archive(1)),
            Some("canonical"),
            "verified",
        ),
        (
            "raw-lossless-archive",
            raw_document(DATE, 8, archive(1)),
            Some("lossless"),
            "verified",
        ),
        (
            "raw-wrong-archive-version",
            raw_document(DATE, 8, archive(2)),
            Some("lossless"),
            INVALID,
        ),
        ("raw-malformed-json", "{}{".into(), None, INVALID),
        (
            "raw-trailing-json",
            raw_document(DATE, 8, Value::Null) + " {}",
            None,
            INVALID,
        ),
    ] {
        let mut fixture = Fixture::new(Mode::Raw, &[DATE]);
        match policy {
            Some("canonical") => {
                fixture.journal["request"]["rawProfile"] = json!("canonical_source_records_v1")
            }
            Some("lossless") => {
                fixture.journal["accepted"]["resolvedCanonicalSelection"]["detailLevel"] =
                    json!("lossless")
            }
            _ => {
                fixture.journal["accepted"]["resolvedCanonicalSelection"]["detailLevel"] =
                    json!("summary")
            }
        }
        fixture.item(0, DATE, &document);
        cases.push(fixture.run(name, expected));
    }

    for (name, version, expected) in [
        ("raw-two-days-v8", 8, "verified"),
        ("raw-mixed-versions", 7, INVALID),
    ] {
        let mut fixture = Fixture::new(Mode::Raw, &[DATE, SECOND_DATE]);
        fixture.journal["accepted"]["resolvedCanonicalSelection"]["detailLevel"] = json!("summary");
        fixture.item(0, DATE, &raw_document(DATE, 8, Value::Null));
        fixture.item(
            1,
            SECOND_DATE,
            &raw_document(SECOND_DATE, version, Value::Null),
        );
        cases.push(fixture.run(name, expected));
    }

    for (name, item, digest, expected) in [
        ("raw-empty-day", Some(DATE), None, "verified"),
        ("raw-missing-day", None, None, INVALID),
        ("raw-crossed-manifest", Some(SECOND_DATE), None, INVALID),
        (
            "raw-digest-on-empty",
            Some(DATE),
            Some(sha256_hex(b"")),
            INVALID,
        ),
    ] {
        let mut fixture = Fixture::new(Mode::Raw, &[DATE]);
        if let Some(item) = item {
            fixture.manifest(item, 0, digest);
        }
        cases.push(fixture.run(name, expected));
    }
    let mut fixture = Fixture::new(Mode::Raw, &[DATE]);
    fixture.manifest(DATE, 0, None);
    fixture.partition(0, SECOND_DATE, 0, 1, 1, true);
    // The raw validator walks accepted dates; journal admission owns stray-group rejection.
    cases.push(fixture.run("raw-stray-unvisited-group", "verified"));
}

fn segment_cases(cases: &mut Vec<Value>, mode: Mode) {
    const INVALID: &str = "invalid_transfer";
    let (item, body, prefix) = if mode == Mode::Raw {
        (DATE, raw_document(DATE, 8, Value::Null), "raw")
    } else {
        (ITEM, "synthetic file bytes".into(), "file")
    };
    let count = i64::try_from(body.len()).unwrap();
    let (left, right) = body.split_at(4);
    for (name, edit, expected) in [
        ("two-segments", "none", "verified"),
        ("changed-spool", "changed", INVALID),
        ("missing-spool", "missing", "storage_error"),
        ("gap", "gap", INVALID),
        ("gap-after-missing", "gap-missing", "storage_error"),
        ("broken-start-before-missing", "start-missing", INVALID),
        ("no-tail-marker", "no-tail", INVALID),
        ("item-byte-count", "item-count", INVALID),
        ("incomplete", "incomplete", INVALID),
        ("missing-segment", "no-segment", INVALID),
        ("negative-index", "negative", INVALID),
    ] {
        let mut fixture = Fixture::new(mode, &[DATE]);
        if mode == Mode::Raw {
            fixture.journal["accepted"]["resolvedCanonicalSelection"]["detailLevel"] =
                json!("summary");
        }
        fixture.manifest(item, count, Some(sha256_hex(body.as_bytes())));
        fixture.partition(
            if edit == "negative" { -1 } else { 0 },
            item,
            i64::from(edit == "start-missing"),
            4,
            count,
            false,
        );
        if !matches!(edit, "missing" | "gap-missing" | "start-missing") {
            fixture.spool(0, if edit == "changed" { "XXXX" } else { left });
        }
        if edit != "incomplete" {
            fixture.partition(
                1,
                item,
                if matches!(edit, "gap" | "gap-missing") {
                    5
                } else {
                    4
                },
                count - 4,
                count + i64::from(edit == "item-count"),
                edit != "no-tail",
            );
            fixture.spool(1, right);
        }
        if edit == "no-segment" {
            fixture.journal["committedPartitions"][1]
                .as_object_mut()
                .unwrap()
                .remove("itemSegment");
        }
        cases.push(fixture.run(&format!("{prefix}-{name}"), expected));
    }
}

fn file_cases(cases: &mut Vec<Value>) {
    for (name, id) in [
        ("file-uppercase-id", ITEM.to_uppercase()),
        ("file-compact-id", ITEM.replace('-', "")),
        ("file-braced-id", format!("{{{ITEM}}}")),
        ("file-urn-id", format!("urn:uuid:{ITEM}")),
    ] {
        let mut fixture = Fixture::new(Mode::File, &[DATE]);
        fixture.item(0, ITEM, "a");
        fixture.journal["committedPartitions"][0]["itemSegment"]["itemID"] = json!(id);
        cases.push(fixture.run(name, "verified"));
    }
    for (name, part, expected) in [
        ("file-empty", None, "verified"),
        ("file-empty-with-partition", Some(ITEM), "invalid_transfer"),
        ("file-unknown-id", Some(SECOND_FILE), "invalid_transfer"),
        ("file-invalid-id", Some("invalid"), "invalid_transfer"),
    ] {
        let mut fixture = Fixture::new(Mode::File, &[DATE]);
        fixture.manifest(ITEM, 0, Some(sha256_hex(b"")));
        if let Some(id) = part {
            fixture.partition(0, id, 0, 0, 0, true);
        }
        cases.push(fixture.run(name, expected));
    }
    let mut fixture = Fixture::new(Mode::File, &[DATE]);
    fixture.manifest(ITEM, 0, Some("0".repeat(64)));
    cases.push(fixture.run("file-empty-crossed-digest", "invalid_transfer"));

    let mut fixture = Fixture::new(Mode::File, &[DATE]);
    // UUID order must win over descriptor order. The smaller UUID hits a missing spool first.
    fixture.manifest(ITEM, 1, Some(sha256_hex(b"a")));
    fixture.partition(0, ITEM, 1, 1, 1, true);
    fixture.manifest(SECOND_FILE, 1, Some(sha256_hex(b"b")));
    fixture.partition(1, SECOND_FILE, 0, 1, 1, true);
    cases.push(fixture.run("file-uuid-order-before-bad-offset", "storage_error"));
}

#[test]
fn synthetic_direct_v1_corpus_oracle() {
    let mut cases = Vec::new();
    raw_cases(&mut cases);
    segment_cases(&mut cases, Mode::Raw);
    segment_cases(&mut cases, Mode::File);
    file_cases(&mut cases);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_CORPUS_ORACLE") {
        serde_json::to_writer(fs::File::create_new(path).unwrap(), &cases).unwrap();
    }
}
