use super::*;

struct Fixture {
    _temporary: TempDir,
    receiver: Receiver,
    session: TransferSession,
    descriptor: TransferPartition,
    directory: std::path::PathBuf,
    file: bool,
    opened: bool,
    sequence: i64,
    received: usize,
}

impl Fixture {
    fn new(file: bool, byte_count: usize, opened: bool) -> Self {
        let temporary = TempDir::new().unwrap();
        let total = i64::try_from(byte_count.max(1)).unwrap();
        let (mut receiver, layout, session) = prepare(&temporary, file, Some(total));
        let mut descriptor = descriptor(
            if file { ITEM } else { DATE },
            total,
            i64::try_from(byte_count).unwrap(),
        );
        descriptor.sha256 = sha256_hex(&vec![b'a'; byte_count]);
        if opened {
            let open = TransferOpen {
                session: session.clone(),
                partition: descriptor.clone(),
            };
            assert_eq!(
                receiver.disposition(open).unwrap().disposition,
                TransferDispositionKind::Needed
            );
        }
        let directory = layout
            .corpus_sessions_dir()
            .join(session.job_id.0.to_string());
        Self {
            _temporary: temporary,
            receiver,
            session,
            descriptor,
            directory,
            file,
            opened,
            sequence: 1,
            received: 0,
        }
    }

    fn pending_path(&self) -> std::path::PathBuf {
        self.directory.join(if self.file {
            "file-pending.partition"
        } else {
            "pending.partition"
        })
    }

    fn projection(&self) -> Value {
        if !self.opened {
            return Value::Null;
        }
        json!({"sessionID":self.session.session_id,"jobID":self.session.job_id,
            "partition":{"index":self.descriptor.index.to_string(),"transferID":self.descriptor.transfer_id,
                "sha256":self.descriptor.sha256,"byteCount":self.descriptor.byte_count.to_string(),
                "chunkCount":self.descriptor.chunk_count.to_string()},
            "nextSequence":self.sequence.to_string(),"receivedBytes":self.received.to_string()})
    }

    fn seed(&mut self, size: usize) {
        let data = vec![b'a'; size];
        let ack = self
            .receiver
            .append(TransferChunk {
                transfer_id: self.descriptor.transfer_id,
                sequence: self.sequence,
                sha256: sha256_hex(&data),
                data,
            })
            .unwrap();
        assert_eq!(ack.sequence, self.sequence);
        self.sequence += 1;
        self.received += size;
    }

    fn completion(&self) -> TransferPartitionComplete {
        TransferPartitionComplete {
            session_id: self.session.session_id,
            job_id: self.session.job_id,
            partition_index: self.descriptor.index,
            transfer_id: self.descriptor.transfer_id,
            partition_sha256: self.descriptor.sha256.clone(),
        }
    }
}

#[derive(Clone, Copy)]
enum ChunkControl {
    Valid,
    WrongTransfer,
    WrongDigest,
    WrongSequence(i64),
}

fn observe_chunk(
    file: bool,
    name: &str,
    capacity: usize,
    opened: bool,
    prefix: Option<usize>,
    size: usize,
    control: ChunkControl,
    admitted: bool,
) -> Value {
    let mut fixture = Fixture::new(file, capacity, opened);
    if let Some(prefix) = prefix {
        fixture.seed(prefix);
    }
    let pending = fixture.projection();
    let data = vec![b'a'; size];
    let chunk = TransferChunk {
        transfer_id: if matches!(control, ChunkControl::WrongTransfer) {
            SwiftUuid(Uuid::nil())
        } else {
            fixture.descriptor.transfer_id
        },
        sequence: match control {
            ChunkControl::WrongSequence(sequence) => sequence,
            _ => fixture.sequence,
        },
        sha256: if matches!(control, ChunkControl::WrongDigest) {
            "0".repeat(64)
        } else {
            sha256_hex(&data)
        },
        data,
    };
    let projection = json!({"transferID":chunk.transfer_id,"sequence":chunk.sequence.to_string(),
        "sha256":chunk.sha256,"payloadLength":size});
    let expected = match fixture.receiver.append(chunk) {
        Ok(ack) => {
            assert!(admitted, "{name}");
            let actual = fs::read(fixture.pending_path()).unwrap();
            assert_eq!(actual, vec![b'a'; fixture.received + size], "{name}");
            let mut receipt = serde_json::to_value(&ack).unwrap();
            receipt["sequence"] = json!(ack.sequence.to_string());
            json!({"status":"append","cursor":{"nextSequence":(ack.sequence + 1).to_string(),
                "receivedBytes":actual.len().to_string()},"acknowledgement":receipt})
        }
        Err(ClientError::InvalidTransfer(_)) => {
            assert!(!admitted, "{name}");
            if opened {
                assert_eq!(
                    fs::read(fixture.pending_path()).unwrap(),
                    vec![b'a'; fixture.received],
                    "{name}"
                );
            } else {
                assert!(!fixture.pending_path().exists());
            }
            json!({"status":"invalid_transfer"})
        }
        other => panic!("unexpected native append {name}: {other:?}"),
    };
    json!({"name":case_name(file,name),"kind":"append","pending":pending,"chunk":projection,"expected":expected})
}

#[derive(Clone, Copy)]
enum Spool {
    Existing,
    CrossedLength,
    CrossedDigest,
    Missing,
}

fn observe_completion(
    file: bool,
    name: &str,
    capacity: usize,
    opened: bool,
    prefix: &[usize],
    spool: Spool,
    change: impl FnOnce(&mut TransferPartitionComplete),
    expected_status: &str,
) -> Value {
    let mut fixture = Fixture::new(file, capacity, opened);
    for size in prefix {
        fixture.seed(*size);
    }
    let pending = fixture.projection();
    let path = fixture.pending_path();
    match spool {
        Spool::Existing => {}
        Spool::CrossedLength => fs::write(&path, vec![b'a'; fixture.received + 1]).unwrap(),
        Spool::CrossedDigest => fs::write(&path, vec![b'b'; fixture.received]).unwrap(),
        Spool::Missing => fs::remove_file(&path).unwrap(),
    }
    let spool_projection = fs::read(&path)
        .ok()
        .map(|bytes| json!({"byteCount":bytes.len().to_string(),"sha256":sha256_hex(&bytes)}));
    let mut completion = fixture.completion();
    change(&mut completion);
    let mut projection = serde_json::to_value(&completion).unwrap();
    projection["partitionIndex"] = json!(completion.partition_index.to_string());
    let journal = fixture.directory.join(if file {
        "file-journal.json"
    } else {
        "journal.json"
    });
    let expected = match fixture.receiver.complete(completion) {
        Ok(ack) => {
            assert!(!path.exists(), "{name}");
            let spool = fixture.directory.join(if file {
                "file-partition-00000000.bin"
            } else {
                "partition-00000000.bin"
            });
            assert_eq!(fs::read(spool).unwrap(), vec![b'a'; capacity], "{name}");
            let mut receipt = serde_json::to_value(&ack).unwrap();
            receipt["partitionIndex"] = json!(ack.partition_index.to_string());
            json!({"status":"commit","acknowledgement":receipt})
        }
        Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
        Err(ClientError::Storage(_)) => json!({"status":"storage_error"}),
        other => panic!("unexpected native completion {name}: {other:?}"),
    };
    assert_eq!(expected["status"], expected_status, "{name}");
    let journal: Value = serde_json::from_slice(&fs::read(journal).unwrap()).unwrap();
    assert_eq!(
        journal["committedPartitions"].as_array().unwrap().len(),
        usize::from(expected_status == "commit")
    );
    json!({"name":case_name(file,name),"kind":"complete","pending":pending,"completion":projection,
        "spool":spool_projection,"expected":expected})
}

fn case_name(file: bool, name: &str) -> String {
    format!("{}-{name}", if file { "file" } else { "raw" })
}

#[test]
fn synthetic_direct_v1_partition_progress_oracle() {
    use ChunkControl::*;
    use Spool::*;

    let mut cases = Vec::new();
    for file in [false, true] {
        let maximum = usize::try_from(CHUNK).unwrap();
        for (name, capacity, opened, prefix, size, control, admitted) in [
            ("first-chunk", 3, true, None, 3, Valid, true),
            ("follow-up", 3, true, Some(1), 2, Valid, true),
            ("missing-pending", 3, false, None, 3, Valid, false),
            ("crossed-transfer", 3, true, None, 3, WrongTransfer, false),
            ("crossed-digest", 3, true, None, 3, WrongDigest, false),
            (
                "past-sequence",
                3,
                true,
                Some(1),
                1,
                WrongSequence(1),
                false,
            ),
            ("future-sequence", 3, true, None, 3, WrongSequence(2), false),
            (
                "negative-sequence",
                3,
                true,
                None,
                3,
                WrongSequence(-1),
                false,
            ),
            ("byte-overrun", 3, true, Some(2), 2, Valid, false),
            (
                "exact-chunk-limit",
                maximum,
                true,
                None,
                maximum,
                Valid,
                true,
            ),
            (
                "chunk-over-limit",
                maximum + 1,
                true,
                None,
                maximum + 1,
                Valid,
                false,
            ),
            ("empty-first-chunk", 3, true, None, 0, Valid, true),
            ("extra-empty-chunk", 3, true, Some(3), 0, Valid, true),
        ] {
            cases.push(observe_chunk(
                file, name, capacity, opened, prefix, size, control, admitted,
            ));
        }
        type Change = fn(&mut TransferPartitionComplete);
        for (name, capacity, opened, prefix, spool, change, expected) in [
            (
                "complete",
                3,
                true,
                &[3][..],
                Existing,
                (|_| {}) as Change,
                "commit",
            ),
            ("zero-byte-commit", 0, true, &[], Existing, |_| {}, "commit"),
            (
                "absent-pending",
                3,
                false,
                &[],
                Existing,
                |_| {},
                "invalid_transfer",
            ),
            (
                "partial-byte-count",
                3,
                true,
                &[2],
                Existing,
                |_| {},
                "invalid_transfer",
            ),
            (
                "too-many-chunks-with-exact-bytes",
                3,
                true,
                &[3, 0],
                Existing,
                |_| {},
                "invalid_transfer",
            ),
            (
                "no-chunks",
                3,
                true,
                &[],
                Existing,
                |_| {},
                "invalid_transfer",
            ),
            (
                "crossed-session",
                3,
                true,
                &[3],
                Existing,
                |end| end.session_id = SwiftUuid(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "crossed-job",
                3,
                true,
                &[3],
                Existing,
                |end| end.job_id = SwiftUuid(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "crossed-index",
                3,
                true,
                &[3],
                Existing,
                |end| end.partition_index = 1,
                "invalid_transfer",
            ),
            (
                "crossed-completion-transfer",
                3,
                true,
                &[3],
                Existing,
                |end| end.transfer_id = SwiftUuid(Uuid::nil()),
                "invalid_transfer",
            ),
            (
                "crossed-partition-digest",
                3,
                true,
                &[3],
                Existing,
                |end| end.partition_sha256 = "0".repeat(64),
                "invalid_transfer",
            ),
            (
                "changed-spool-size",
                3,
                true,
                &[3],
                CrossedLength,
                |_| {},
                "invalid_transfer",
            ),
            (
                "changed-spool-digest",
                3,
                true,
                &[3],
                CrossedDigest,
                |_| {},
                "invalid_transfer",
            ),
            (
                "missing-spool",
                3,
                true,
                &[3],
                Missing,
                |_| {},
                "storage_error",
            ),
        ] {
            cases.push(observe_completion(
                file, name, capacity, opened, prefix, spool, change, expected,
            ));
        }
    }
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_PARTITION_PROGRESS_ORACLE") {
        let output = fs::File::create_new(path).unwrap();
        serde_json::to_writer(output, &cases).unwrap();
    }
}
