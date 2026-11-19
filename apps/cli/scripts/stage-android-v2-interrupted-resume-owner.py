#!/usr/bin/env python3
"""Stage a private two-step native interrupted Android raw resume owner."""

import argparse
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

BASE = "02b782efe7fd177da45d9c1a4d7b7fdc9ddc8233"
CLIENT = Path("apps/cli/crates/healthmd-client")
EXAMPLE = "healthmd-private-interrupted-resume-owner"
BUSY_ORACLE = "healthmd-private-interrupted-resume-busy-oracle"
LEASE_HOLDER = "healthmd-private-interrupted-resume-lease-holder"
SUPPORT = Path("apps/cli/scripts/qualify-android-v2-raw-resume-oracle.py")
PINS = {
    CLIENT / "src/direct.rs": "4fce39e7c84e8e6c5cf9ab04db5fe8f21af617fb30cb6c19a8210f7cb10456cf",
    CLIENT / "src/direct_fake_peer_tests.rs": "388a3e0353cfb2a885812acee695475f566a974a9b3b16cce853c1b4a70b5eb7",
    CLIENT / "src/v2_receiver.rs": "54ff5a79ab911c3be20bbf7348895d9db9159007e20d52f2724c69c0aefc36c3",
    CLIENT / "src/v2_job.rs": "8880dcf6dbb6644fc32d0e5ff4c2a0e885db4fa721885b885228013f67a3c0ff",
    CLIENT / "src/limits.rs": "d9960807c8ebe75f4f73aa9e50d6b1a7f945bb3a1f0fe737ccc65cb1369cc18c",
    CLIENT / "Cargo.toml": "79cf4b483f915e306a967a578550568cacc184813f45ba2957bac2e55ff489a6",
    Path("apps/cli/Cargo.lock"): "104bfcb3bc5dabfe303aaef81b6d94c8e5289e938bb7fd5ba2371ef10007dda8",
}
SUPPORT_SHA256 = "ec368d54a75285e14f30f5eb5a7e5acbc654b110ae1f76e9c25195f79896ec70"
# The bounded native and installed proof used these exact generated sources.
ATOMIC_SOURCE_PINS_SHA256 = "7643cbb94a8954b8ccd7651fd8eaae737019d2087d96ee377e772e1215f86462"
ARTIFACT_BYTES = 1242
ARTIFACT_HASH = "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8"
TEMPLATE = Path(__file__).resolve().parents[1] / "tests/typescript-host/android-raw-interrupted-owner.rs.txt"
ARTIFACT = Path("apps/cli/tests/typescript-host/android-raw-resume-expected.json")


def load_support(repository):
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("retained_rust_oracle", repository / SUPPORT)
    module = importlib.util.module_from_spec(spec)
    # Validate the exact ordinary qualifier before loading its shared staging helpers.
    assert hashlib.sha256((repository / SUPPORT).read_bytes()).hexdigest() == SUPPORT_SHA256
    spec.loader.exec_module(module)
    return module


def unpack(repository, snapshot, support):
    archive = subprocess.check_output(["git", "archive", BASE, *support.ARCHIVE], cwd=repository)
    with tarfile.open(fileobj=io.BytesIO(archive)) as bundle:
        for entry in bundle:
            path = Path(entry.name)
            assert not path.is_absolute() and ".." not in path.parts
            if entry.isdir():
                continue
            assert entry.isfile(), entry.name
            target = snapshot / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(entry) as source, target.open("xb") as copied:
                shutil.copyfileobj(source, copied)
    for path, expected in PINS.items():
        assert support.sha(snapshot / path) == expected, str(path)


def expose_private_transport(client, support):
    direct = client / "src/direct.rs"
    source = support.replace_exact(
        direct.read_text(), "#[cfg(test)]\ntokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
        "tokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
    )
    original = support.between(source, "async fn bind_listener(", "#[derive(Clone, Copy, Default)]")
    private = support.replace_exact(
        original, "    #[cfg(test)]\n    if let Ok(listener) = SYNTHETIC_RESUME_LISTENER.try_with",
        "    SYNTHETIC_RESUME_LISTENER.try_with",
    )
    private = support.replace_exact(private, '''    }) {
        return listener;
    }

    TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(connection_error)''', '''    }).map_err(|_| ClientError::Connection("private resume listener scope required".into()))?''')
    # Leave the archived public preflight in order and share its native transfer
    # continuation with the private owner that already holds the execution guard.
    source = support.replace_exact(source, '''        let _execution = jobs.acquire_execution(request.job_id)?;
        let mut record = jobs.load(request.job_id)?;''', '''        let execution = jobs.acquire_execution(request.job_id)?;
        self.export_android_with_execution(request, selected, port, timeout, jobs, execution)
            .await
    }

    async fn export_android_with_execution(
        &self,
        request: v2::ExportRequest,
        selected: Uuid,
        port: u16,
        timeout: Duration,
        jobs: V2JobStore,
        _execution: crate::job::JobExecutionGuard,
    ) -> Result<AndroidExportResult, ClientError> {
        let mut record = jobs.load(request.job_id)?;''')
    direct.write_text(support.replace_exact(source, original, private) + '''
#[path = "synthetic_installed_interrupted_resume.rs"]
pub mod synthetic_installed_interrupted_resume;
''')

    receiver = client / "src/v2_receiver.rs"
    source = receiver.read_text()
    fixture = support.between(
        source, "    pub(crate) struct RawSnapshotFixture {",
        "    #[test]\n    fn android_raw_snapshot_transfer_is_durable_and_validated",
    )
    (receiver.parent / "synthetic_installed_raw_fixture.rs").write_text('''use chrono::Duration;
use healthmd_protocol::{
    encoding::SwiftUuid, models::TransferChunk, transfer::encode_binary_chunk,
    v2::{ArtifactSchema, DateSelection, ExportProduct, PeerBinding,
         RawSnapshotFormat, RawSnapshotScope, ResolvedRange},
};
use super::*;

''' + fixture)
    receiver.write_text(source + '''
#[path = "synthetic_installed_raw_fixture.rs"]
mod synthetic_installed_raw_fixture;
pub(crate) use synthetic_installed_raw_fixture::raw_snapshot_fixture as installed_raw_snapshot_fixture;
''')


def materialize_owner(client, support):
    source = (client / "src/direct_fake_peer_tests.rs").read_text()
    journey_start = "async fn android_raw_resume_transfers_only_uncommitted_partition_after_disconnect() {"
    ranges = [
        ("#[derive(Clone, Default)]\nstruct MemoryCredentials", "fn test_client("),
        ("fn test_client_with_credentials(", "async fn connect_fake_mobile("),
        ("async fn authenticate_fake_mobile(", "async fn pair_fake_ios("),
        ("async fn android_raw_export_peer(", "async fn reconcile_retained_android_acknowledgement("),
        ("fn assert_unchanged_android_resume_artifact(", "#[tokio::test]"),
        ("async fn open_android_raw_session(", "#[tokio::test]"),
    ]
    helpers = "\n".join(support.between(source, first, last).rstrip() for first, last in ranges)
    helpers = support.replace_exact(helpers, '''        port: u16,
    ) -> Result<AndroidExportResult, ClientError> {
        self.revalidate(client)?;
        client
            .resume_android(
                self.record.request.job_id,
                Some(self.record.request.source_installation_id),
                port,
                Duration::from_secs(5),
            )
            .await''', '''        port: u16,
        jobs: V2JobStore,
        execution: crate::job::JobExecutionGuard,
    ) -> Result<AndroidExportResult, ClientError> {
        let request = self.record.request.clone();
        validate_v2_job_time(request.created_at, request.expires_at)?;
        let selected = client.selected_device_id(Some(request.source_installation_id)).await?;
        client.export_android_with_execution(
            request, selected, port, Duration::from_secs(5), jobs, execution,
        ).await''')
    assert source.count(journey_start) == 1
    assert source.endswith("\n}\n")
    journey = source[source.index(journey_start):]
    journey = support.replace_exact(journey, journey_start, "pub async fn run(characterize_incumbent: bool) -> Result<(), ()> {")
    journey = support.replace_exact(journey, "let temporary = TempDir::new().unwrap();", "let temporary = new_private_root();")
    control = support.between(
        journey, "    // Change only a valid synthetic retained transfer identity.",
        "    let (listener, stream, port) = bind_synthetic_android_listener().await;",
    )
    journey = support.replace_exact(journey, control, '''    fs::write(temporary.path().join("before-record.json"), &before_record).unwrap();
    fs::write(temporary.path().join("before-journal.json"), &before_journal).unwrap();
    fs::write(temporary.path().join("before-identity.json"), &identity_bytes).unwrap();
    assert_eq!(before_counts, (3, 2, 0));

    let jobs = V2JobStore::new(client.layout.clone()).unwrap();
    let command = publish_pause(&view).and_then(|()| read_command());
    let assert_unchanged_pause = || {
        assert_eq!(fs::read(&record_path).unwrap(), before_record);
        assert_eq!(fs::read(&journal_path).unwrap(), before_journal);
        assert_eq!(fs::read(&pending).unwrap(), b"");
        assert!(!artifact.try_exists().unwrap());
        assert_unchanged_android_resume_artifact(&first_path, first_bytes, &metadata);
    };
    if characterize_incumbent && command == Ok(true) {
        let native = SYNTHETIC_RESUME_LISTENER.scope(
            std::cell::RefCell::new(None),
            client.resume_android(job_id, Some(trust.installation_id.0), 0, Duration::from_secs(5)),
        ).await;
        assert!(matches!(native, Err(ClientError::JobBusy(found)) if found == job_id));
        let counts = read_counts();
        assert_eq!(counts, (4, 2, 0));
        assert_unchanged_pause();
        finish_private_owner(temporary, "incumbent_job_busy", 1, counts);
        return Err(());
    }
    let admission = if command == Ok(true) {
        match jobs.acquire_execution(job_id) {
            Ok(guard) => Some(guard),
            Err(ClientError::JobBusy(found)) if found == job_id => {
                assert_eq!(read_counts(), before_counts);
                assert_unchanged_pause();
                finish_private_owner(temporary, "job_busy", 0, before_counts);
                return Err(());
            }
            Err(_) => return Err(()),
        }
    } else {
        None
    };
    if admission.is_some() {
        assert!(matches!(jobs.acquire_execution(job_id), Err(ClientError::JobBusy(found)) if found == job_id));
    }
    if seal.revalidate(&client).is_err() {
        if admission.is_some() {
            assert!(matches!(jobs.acquire_execution(job_id), Err(ClientError::JobBusy(found)) if found == job_id));
        }
        assert_eq!(read_counts(), before_counts);
        finish_private_owner(temporary, "seal_refused", 0, before_counts);
        return Err(());
    }
    if command != Ok(true) {
        assert_eq!(read_counts(), before_counts);
        assert_unchanged_pause();
        let outcome = if command == Ok(false) { "paused_eof" } else { "command_refused" };
        finish_private_owner(temporary, outcome, 0, before_counts);
        return command.map(|_| ());
    }

''')
    journey = support.replace_exact(journey, "        seal.resume(&client, port),",
                                    "        seal.resume(&client, port, jobs.clone(), admission.ok_or(())?),")
    journey = support.replace_exact(journey, '''        let reopened = client.v2_job_record(job_id).unwrap();
        assert_eq!(reopened.state, JobState::Preparing);''', '''        let reopened = client.v2_job_record(job_id).unwrap();
        assert!(matches!(jobs.acquire_execution(job_id), Err(ClientError::JobBusy(found)) if found == job_id));
        assert_eq!(reopened.state, JobState::Preparing);''')
    journey = support.replace_exact(journey, '''    let result = result.unwrap();
    assert_eq!(result.port, port);''', '''    let result = result.unwrap();
    drop(jobs.acquire_execution(job_id).unwrap());
    assert_eq!(result.port, port);''')
    tail = '''    let memory = credentials.0.lock().expect("memory credential lock");
    assert_eq!((memory.reads, memory.writes, memory.deletes), (6, 3, 0));
}
'''
    journey = support.replace_exact(journey, tail, '''    let counts = read_counts();
    assert_eq!(counts, (6, 3, 0));
    let body = fs::read(artifact).unwrap();
    assert_eq!(body, fixture.snapshot);
    finish_private_owner(temporary, "completed", 1, counts);
    let mut output = io::stdout().lock();
    output.write_all(&body).and_then(|()| output.flush()).map_err(|_| ())
}
''')
    template = support.replace_exact(TEMPLATE.read_text(), "// @pinned-native-helpers@", helpers)
    template = support.replace_exact(template, "// @pinned-native-journey@", journey.rstrip())
    (client / "src/synthetic_installed_interrupted_resume.rs").write_text(template)
    examples = client / "examples"
    examples.mkdir(exist_ok=True)
    example = '''use std::process::ExitCode;

fn main() -> ExitCode {
    const ERROR: &str = "healthmd: private interrupted Android raw resume unavailable";
    if std::env::args_os().nth(1).is_some() {
        eprintln!("{ERROR}");
        return ExitCode::FAILURE;
    }
    std::panic::set_hook(Box::new(|_| {}));
    let result = std::panic::catch_unwind(|| {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_| ())?;
        runtime.block_on(healthmd_client::direct::synthetic_installed_interrupted_resume::run(false))
    });
    if matches!(result, Ok(Ok(()))) {
        return ExitCode::SUCCESS;
    }
    eprintln!("{ERROR}");
    ExitCode::FAILURE
}
'''
    (examples / f"{EXAMPLE}.rs").write_text(example)
    (examples / f"{BUSY_ORACLE}.rs").write_text(
        support.replace_exact(example, "::run(false)", "::run(true)")
    )
    (examples / f"{LEASE_HOLDER}.rs").write_text('''use std::process::ExitCode;

fn main() -> ExitCode {
    if std::env::args_os().nth(1).is_none()
        && healthmd_client::direct::synthetic_installed_interrupted_resume::hold_execution_lease().is_ok()
    {
        return ExitCode::SUCCESS;
    }
    eprintln!("healthmd: private interrupted resume lease unavailable");
    ExitCode::FAILURE
}
''')


def main():
    if not __debug__:
        raise SystemExit("Run the stage with assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    repository = Path(subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], cwd=Path(__file__).resolve().parent, text=True,
    ).strip()).resolve()
    allowed = repository / ".pi/rn-migration/desktop-resume-success-next/interrupted-installed-native"
    output = args.output.resolve()
    if allowed not in output.parents:
        parser.error("--output must be a fresh directory under the isolated interrupted owner lane")
    output.mkdir(mode=0o700)
    support = load_support(repository)
    snapshot = output / "source"
    snapshot.mkdir()
    native = output / "native-roots"
    native.mkdir(mode=0o700)
    unpack(repository, snapshot, support)
    expose_private_transport(snapshot / CLIENT, support)
    materialize_owner(snapshot / CLIENT, support)
    fixture = subprocess.check_output(["git", "show", f"{BASE}:{ARTIFACT.as_posix()}"], cwd=repository)
    assert len(fixture) == ARTIFACT_BYTES and support.digest(fixture) == ARTIFACT_HASH
    (output / "raw-artifact-expected.bin").write_bytes(fixture)
    expected = {
        "version": 1, "stage": "paused", "committedPartitions": 1, "committedBytes": "621",
        "jobRecordVersion": 2, "productId": "android_provider_native_snapshot_v1", "format": "json",
        "artifactSchema": "healthmd.raw-snapshot", "artifactSchemaMajor": 1,
    }
    frame = json.dumps(expected, sort_keys=True, separators=(",", ":")).encode() + b"\n"
    assert len(frame) <= 512
    (output / "pause-frame-expected.jsonl").write_bytes(frame)
    generated = {str(path.relative_to(snapshot)): support.sha(path)
                 for path in sorted(snapshot.rglob("*")) if path.is_file()}
    support.json_file(output / "source-pins.json", generated)
    assert support.sha(output / "source-pins.json") == ATOMIC_SOURCE_PINS_SHA256, "verified atomic source drift"
    support.json_file(output / "receipt.json", {
        "status": "staged_only", "base": BASE, "stage_sha256": support.sha(Path(__file__)),
        "template_sha256": support.sha(TEMPLATE), "source_pins_sha256": support.sha(output / "source-pins.json"),
        "pause_frame_bytes": len(frame), "pause_frame_sha256": support.digest(frame),
        "artifact_bytes": ARTIFACT_BYTES, "artifact_sha256": ARTIFACT_HASH,
        "build_env": {"HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROOT": str(native),
                      "CARGO_TARGET_DIR": str(repository / "apps/cli/target"), "CARGO_NET_OFFLINE": "true"},
        "build_command": ["rustup", "run", "1.88.0", "cargo", "build", "--locked", "--offline",
                          "-p", "healthmd-client", "--example", EXAMPLE],
        "workspace": str(snapshot / "apps/cli"),
        "unrun": ["Compilation, child rendezvous, native loopback, Node embedding and release"],
    })


if __name__ == "__main__":
    main()
