//! Build-only ingest receipt comparison. The ordinary gateway owns every commit.

use std::{
    io::ErrorKind,
    os::unix::fs::MetadataExt as _,
    path::{Path, PathBuf},
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_cli::mcp::{self, IngestObservation, IngestServeError, IngestServeOptions};
use healthmd_client::direct::{PrivateAgentDataProcess, PrivateAgentDataRunner};
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    time::{Instant, timeout_at},
};

include!(env!("HEALTHMD_INSTALLED_AGENT_INGEST_SHADOW_CONFIG"));

const OBSERVATION_LIMIT: usize = 8;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const FRAME_TIMEOUT: Duration = Duration::from_secs(3);

struct Comparison {
    role: &'static str,
    facts: Value,
    incumbent: Value,
}

pub(super) async fn serve(options: IngestServeOptions) -> Result<(), IngestServeError> {
    if !qualification_store(&options.database) {
        return mcp::serve_ingest_gateway(options).await;
    }
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        eprintln!("healthmd Agent Data ingest shadow: unavailable");
        return mcp::serve_ingest_gateway(options).await;
    };
    let (offer, receive) = mpsc::channel(OBSERVATION_LIMIT);
    let worker = tokio::spawn(compare_committed(runner, receive));
    let result = mcp::serve_ingest_gateway_observed(options, move |observation| {
        if let Ok(slot) = offer.try_reserve()
            && let Some(job) = admit(&observation)
        {
            slot.send(job);
        }
    })
    .await;
    let _ = worker.await;
    result
}

pub(super) async fn ingest(
    database: PathBuf,
    manifest: PathBuf,
    artifact: PathBuf,
) -> Result<Value, mcp::DataStoreOpenError> {
    if !qualification_store(&database) || !qualification_upload(&database, &manifest, &artifact) {
        return mcp::ingest_data(database, manifest, artifact).await;
    }
    let (offer, mut receive) = mpsc::channel(1);
    let result = mcp::ingest_data_observed(database, manifest, artifact, move |observation| {
        if let Some(job) = admit(&observation) {
            let _ = offer.try_send(job);
        }
    })
    .await;
    if let Ok(job) = receive.try_recv() {
        match PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
        {
            Ok(runner) => compare_one(&runner, job).await,
            Err(_) => eprintln!("healthmd Agent Data ingest shadow: unavailable"),
        }
    }
    result
}

fn qualification_upload(database: &Path, manifest: &Path, artifact: &Path) -> bool {
    let Some(parent) = database.parent() else {
        return false;
    };
    let uploads = parent.join("uploads");
    if !uploads
        .canonicalize()
        .is_ok_and(|resolved| resolved == uploads)
    {
        return false;
    }
    [manifest, artifact].into_iter().all(|path| {
        path.parent() == Some(uploads.as_path())
            && match path.symlink_metadata() {
                Ok(metadata) => metadata.is_file() && metadata.nlink() == 1,
                Err(error) => error.kind() == ErrorKind::NotFound,
            }
    })
}

fn qualification_store(database: &Path) -> bool {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    let Some(parent) = database.parent() else {
        return false;
    };
    database
        .file_name()
        .is_some_and(|name| name == "agent-data.sqlite")
        && parent.parent() == Some(root)
        && parent
            .canonicalize()
            .is_ok_and(|resolved| resolved == parent)
        && [root, parent].iter().all(|directory| {
            directory
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
        })
        && match database.symlink_metadata() {
            Ok(metadata) => metadata.is_file() && metadata.nlink() == 1,
            Err(error) => error.kind() == ErrorKind::NotFound,
        }
}

fn admit(observation: &IngestObservation<'_>) -> Option<Comparison> {
    let manifest_digest = sha256_hex(observation.manifest);
    let (role, label) = match observation.declared_artifact_sha256 {
        None if INGEST_MANIFEST_REFUSALS.contains(&manifest_digest.as_str()) => {
            let code = observation.receipt.pointer("/rejection/code")?.as_str()?;
            let label = match code {
                "manifest_incomplete" => "manifest_incomplete",
                "transient" => "transient",
                _ => return None,
            };
            ("manifest_refusal", label)
        }
        Some(declared) => {
            let (requested_role, _, _) =
                INGEST_ADMISSIONS
                    .iter()
                    .copied()
                    .find(|(_, manifest, artifact)| {
                        *manifest == manifest_digest && *artifact == declared
                    })?;
            let known_authority = observation.partition.is_some_and(known_authority);
            match observation.receipt.get("outcome")?.as_str()? {
                "accepted" if known_authority => (requested_role, requested_role),
                "rejected"
                    if observation.surface == "local"
                        && observation.artifact_byte_count.is_none()
                        && observation.measured_artifact_sha256.is_none()
                        && (observation.partition.is_none() || known_authority)
                        && observation
                            .receipt
                            .pointer("/rejection/code")
                            .and_then(Value::as_str)
                            == Some("transient") =>
                {
                    ("artifact_unavailable", "transient")
                }
                "rejected"
                    if requested_role == "complete"
                        && (observation.partition.is_none() || known_authority)
                        && observation.artifact_byte_count.is_some_and(|count| {
                            INGEST_INTEGRITY_ADMISSIONS
                                .contains(&(count, observation.measured_artifact_sha256))
                        }) =>
                {
                    let label = if observation.measured_artifact_sha256.is_some() {
                        "checksum_invalid"
                    } else {
                        "truncated"
                    };
                    ("integrity_refusal", label)
                }
                _ => return None,
            }
        }
        None => return None,
    };
    Some(Comparison {
        role: label,
        facts: json!({"role":role,"surface":observation.surface,"manifest":STANDARD.encode(observation.manifest),
            "artifactByteCount":observation.artifact_byte_count.map(|count| count.to_string()),
            "artifactSha256":observation.measured_artifact_sha256,"partition":observation.partition}),
        incumbent: observation.receipt.clone(),
    })
}

fn known_authority(partition: &Value) -> bool {
    let authority = partition
        .pointer("/authoritative/revision_id")
        .and_then(Value::as_str);
    let completeness = partition
        .pointer("/authoritative/completeness/type")
        .and_then(Value::as_str);
    INGEST_ADMISSIONS.iter().any(|(role, _, digest)| {
        Some(*digest) == authority
            && matches!(
                (*role, completeness),
                ("complete", Some("complete")) | ("finalized_partial", Some("partial"))
            )
    })
}

async fn compare_committed(
    runner: PrivateAgentDataRunner,
    mut receive: mpsc::Receiver<Comparison>,
) {
    for _ in 0..OBSERVATION_LIMIT {
        let Some(job) = receive.recv().await else {
            break;
        };
        compare_one(&runner, job).await;
    }
}

async fn compare_one(runner: &PrivateAgentDataRunner, job: Comparison) {
    let label = job.role;
    let result = match runner.start(Instant::now() + STARTUP_TIMEOUT).await {
        Ok(child) => compare(child, job).await,
        Err(_) => "unavailable",
    };
    eprintln!("healthmd Agent Data ingest shadow: {label} {result}");
}

async fn compare(mut child: PrivateAgentDataProcess, job: Comparison) -> &'static str {
    let deadline = Instant::now() + FRAME_TIMEOUT;
    let candidate = timeout_at(deadline, async {
        child
            .send(json!({"version":1,"role":"committed_ingest"}))
            .await?;
        child.send(job.facts).await?;
        child.receive().await
    })
    .await;
    let Ok(Ok(reply)) = candidate else {
        let _ = child.terminate().await;
        return "unavailable";
    };
    if child.close(Instant::now() + FRAME_TIMEOUT).await.is_err() {
        return "unavailable";
    }
    if reply == json!({"receipt":job.incumbent}) {
        "match"
    } else {
        "mismatch"
    }
}
