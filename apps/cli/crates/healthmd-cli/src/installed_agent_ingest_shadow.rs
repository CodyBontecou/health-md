//! Build-only ingest transport and receipt comparisons. The ordinary gateway owns every commit.

use std::{
    io::ErrorKind,
    os::unix::fs::MetadataExt as _,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_cli::mcp::{
    self, HeadObserver, ImportIndexObserver, IngestHeadObservation, IngestHeadRefusal,
    IngestIndexFamily, IngestObservation, IngestPromotionObserver, IngestServeError, IngestServeOptions,
    IngestTransportObservation, IngestTransportOutcome, TransportObserver,
};
use healthmd_client::direct::{PrivateAgentDataProcess, PrivateAgentDataRunner};
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    time::{Instant, timeout_at},
};

include!(env!("HEALTHMD_INSTALLED_AGENT_INGEST_SHADOW_CONFIG"));

const OBSERVATION_LIMIT: usize = 8;
const TRANSPORT_OBSERVATION_LIMIT: usize = 32;
const HEAD_OBSERVATION_LIMIT: usize = 48;
const TRANSPORT_QUEUE_LIMIT: usize = 4;
const MAXIMUM_WITNESS_BODY_BYTES: usize = 2 * 1_048_576;
const TRANSPORT_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_TRANSPORT_PINS");
const HEAD_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_HEAD_PINS");
const STARTUP_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_STARTUP_PINS");
const STARTUP_ROOT: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_STARTUP_ROOT");
const PROMOTION_MANIFEST_PINS: Option<&str> =
    option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_PROMOTION_MANIFEST_PINS");
const PROMOTION_PREIMAGE_PINS: Option<&str> =
    option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_PROMOTION_PREIMAGE_PINS");
const RAW_INDEX_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_RAW_INDEX_PINS");
const DAILY_INDEX_PINS: Option<&str> =
    option_env!("HEALTHMD_INSTALLED_AGENT_INGEST_DAILY_INDEX_PINS");
const SOURCE_INDEX_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_SOURCE_INDEX_PINS");
const IMPORT_SOURCE_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_IMPORT_SOURCE_PINS");
const IMPORT_INPUT_PINS: Option<&str> = option_env!("HEALTHMD_INSTALLED_AGENT_IMPORT_INPUT_PINS");
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const FRAME_TIMEOUT: Duration = Duration::from_secs(3);

struct Comparison {
    role: &'static str,
    frame_role: &'static str,
    facts: Value,
    incumbent: Value,
}

pub(super) struct PendingComparison {
    jobs: Vec<Comparison>,
    unavailable_role: Option<&'static str>,
}

impl PendingComparison {
    fn new(jobs: Vec<Comparison>, unavailable_role: Option<&'static str>) -> Option<Self> {
        (!jobs.is_empty()).then_some(Self { jobs, unavailable_role })
    }

    pub(super) async fn after_native_output(self) {
        use std::io::Write as _;
        match PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
        {
            Ok(runner) => {
                for job in self.jobs {
                    compare_one(&runner, job).await;
                }
            }
            Err(_) => {
                let mut stderr = std::io::stderr().lock();
                if let Some(role) = self.unavailable_role {
                    let _ = writeln!(stderr, "healthmd Agent Data ingest shadow: {role} unavailable");
                } else {
                    let _ = writeln!(stderr, "healthmd Agent Data ingest shadow: unavailable");
                }
            }
        }
    }
}

type ComparedData = Result<(Value, Option<PendingComparison>), mcp::DataStoreOpenError>;

struct PromotionObserver {
    revision_pins: Option<(&'static str, &'static str)>,
    offer: mpsc::Sender<Comparison>,
}

struct SourceIndexObserver {
    offer: mpsc::Sender<Comparison>,
    import_offer: mpsc::Sender<Comparison>,
}

fn has_pin(pins: &str, value: &str) -> bool {
    pins.split(',').any(|pin| pin == value)
}

fn has_source_path(pins: &str, path: &str) -> bool {
    pins.split(',').any(|pin| pin.splitn(3, ':').nth(2) == Some(path))
}

impl ImportIndexObserver for SourceIndexObserver {
    fn admits_path(&self, path: &Path, relative_path: &str) -> bool {
        (SOURCE_INDEX_PINS
            .is_some_and(|pins| self.offer.capacity() != 0 && has_source_path(pins, relative_path))
            || (self.observes_bookkeeping()
                && IMPORT_SOURCE_PINS.is_some_and(|pins| has_source_path(pins, relative_path))))
            && path.canonicalize().is_ok_and(|resolved| resolved == path)
            && path
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_file() && meta.nlink() == 1)
    }

    fn admits_snapshot(&self, relative_path: &str, format: &str, digest: &str) -> bool {
        let key = format!("{digest}:{format}:{relative_path}");
        SOURCE_INDEX_PINS.is_some_and(|pins| has_pin(pins, &key))
            || (self.observes_bookkeeping()
                && IMPORT_SOURCE_PINS.is_some_and(|pins| has_pin(pins, &key)))
    }

    fn observe(&self, relative_path: &str, format: &str, bytes: &[u8], outcome: &Value) {
        if let Ok(slot) = self.offer.try_reserve()
            && SOURCE_INDEX_PINS.is_some_and(|pins| {
                has_pin(pins, &format!("{}:{format}:{relative_path}", sha256_hex(bytes)))
            })
        {
            slot.send(Comparison {
                role: "source_index",
                frame_role: "source_index_compare",
                facts: json!({"relativePath":relative_path,"sourceFormat":format,"artifact":STANDARD.encode(bytes)}),
                incumbent: outcome.clone(),
            });
        }
    }

    fn observes_bookkeeping(&self) -> bool {
        IMPORT_SOURCE_PINS.is_some() && IMPORT_INPUT_PINS.is_some()
    }

    fn observe_bookkeeping(&self, input: Value, outcome: Value) {
        if let Some(pins) = IMPORT_INPUT_PINS
            && let Ok(encoded) = serde_json::to_vec(&input)
            && has_pin(pins, &sha256_hex(&encoded))
        {
            let _ = self.import_offer.try_send(Comparison {
                role: "import_bookkeeping",
                frame_role: "import_bookkeeping_compare",
                facts: input,
                incumbent: outcome,
            });
        }
    }
}

pub(super) async fn import(
    database: PathBuf,
    directory: PathBuf,
) -> ComparedData {
    let enabled = SOURCE_INDEX_PINS.is_some()
        || (IMPORT_SOURCE_PINS.is_some() && IMPORT_INPUT_PINS.is_some());
    if !(enabled
        && qualification_store(&database)
            && database
                .parent()
                .is_some_and(|parent| parent.join("root") == directory)
            && directory
                .canonicalize()
                .is_ok_and(|resolved| resolved == directory)
            && directory
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_dir() && meta.mode() & 0o077 == 0)) {
        return mcp::import_data(database, directory).await.map(|value| (value, None));
    }
    let (offer, mut receive) = mpsc::channel(TRANSPORT_QUEUE_LIMIT);
    let (import_offer, mut receive_import) = mpsc::channel(1);
    let result = mcp::import_data_observed(
        database,
        directory,
        SourceIndexObserver { offer, import_offer },
    )
    .await?;
    let jobs: Vec<_> = std::iter::from_fn(|| receive.try_recv().ok())
        .chain(std::iter::from_fn(|| receive_import.try_recv().ok()))
        .collect();
    let role = jobs.first().map(|job| job.role);
    Ok((result, PendingComparison::new(jobs, role)))
}

impl PromotionObserver {
    fn channel() -> Option<(Arc<dyn IngestPromotionObserver>, mpsc::Receiver<Comparison>)> {
        let revision_pins = PROMOTION_MANIFEST_PINS.zip(PROMOTION_PREIMAGE_PINS);
        if revision_pins.is_none() && RAW_INDEX_PINS.is_none() && DAILY_INDEX_PINS.is_none() {
            return None;
        }
        let (offer, receive) = mpsc::channel(TRANSPORT_QUEUE_LIMIT);
        Some((
            Arc::new(Self {
                revision_pins,
                offer,
            }),
            receive,
        ))
    }
}

impl IngestPromotionObserver for PromotionObserver {
    fn admits_manifest(&self, manifest: &[u8]) -> bool {
        self.revision_pins.is_some_and(|(manifests, _)| {
            let digest = sha256_hex(manifest);
            manifests.split(',').any(|pin| pin == digest)
        })
    }

    fn committed(&self, manifest: &[u8], preimage: &Value, outcome: &Value) {
        let Some((_, preimages)) = self.revision_pins else {
            return;
        };
        let Ok(slot) = self.offer.try_reserve() else {
            return;
        };
        let Ok(preimage_bytes) = serde_json::to_vec(&json!([sha256_hex(manifest), preimage]))
        else {
            return;
        };
        let digest = sha256_hex(&preimage_bytes);
        if preimages.split(',').any(|pin| pin == digest) {
            slot.send(Comparison {
                role: "promotion",
                frame_role: "ingest_promotion_compare",
                facts: json!({"manifest":STANDARD.encode(manifest),"preimage":preimage}),
                incumbent: outcome.clone(),
            });
        }
    }

    fn admits_index(
        &self,
        family: IngestIndexFamily,
        manifest: &[u8],
        source_format: &str,
    ) -> bool {
        let pins = match family {
            IngestIndexFamily::Raw => RAW_INDEX_PINS,
            IngestIndexFamily::Daily => DAILY_INDEX_PINS,
        };
        pins.is_some_and(|pins| {
            let key = format!("{}:{source_format}", sha256_hex(manifest));
            pins.split(',').any(|pin| pin == key)
        })
    }

    fn index_committed(
        &self,
        family: IngestIndexFamily,
        manifest: &[u8],
        bytes: &[u8],
        source_format: &str,
        outcome: &Value,
    ) {
        if let Ok(slot) = self.offer.try_reserve() {
            let (role, frame_role) = match family {
                IngestIndexFamily::Raw => ("raw_index", "raw_ingest_index_compare"),
                IngestIndexFamily::Daily => ("daily_index", "daily_ingest_index_compare"),
            };
            slot.send(Comparison {
                role,
                frame_role,
                facts: json!({"manifest":STANDARD.encode(manifest),"artifact":STANDARD.encode(bytes),
                    "sourceFormat":source_format}),
                incumbent: outcome.clone(),
            });
        }
    }
}

pub(super) async fn serve(options: IngestServeOptions) -> Result<(), IngestServeError> {
    if let Some((job, native_policy)) = admit_startup(&options) {
        return serve_startup_witness(options, native_policy, job).await;
    }
    if !qualification_store(&options.database) {
        return mcp::serve_ingest_gateway(options).await;
    }
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        eprintln!("healthmd Agent Data ingest shadow: unavailable");
        return mcp::serve_ingest_gateway(options).await;
    };
    let runner = Arc::new(runner);
    let (offer, receive) = mpsc::channel(OBSERVATION_LIMIT);
    let worker = tokio::spawn(compare_observations(
        runner.clone(),
        receive,
        OBSERVATION_LIMIT,
    ));
    let receipts = move |observation: IngestObservation<'_>| {
        if let Ok(slot) = offer.try_reserve()
            && let Some(job) = admit(&observation)
        {
            slot.send(job);
        }
    };
    let (transport_worker, transport) = if let Some(pins) = TRANSPORT_PINS {
        let (offer, receive) = mpsc::channel(TRANSPORT_QUEUE_LIMIT);
        let transport_worker = tokio::spawn(compare_observations(
            runner.clone(),
            receive,
            TRANSPORT_OBSERVATION_LIMIT,
        ));
        let transport: Arc<TransportObserver> = Arc::new(move |observation| {
            if let Ok(slot) = offer.try_reserve()
                && let Some(job) = admit_transport(pins, observation)
            {
                slot.send(job);
            }
        });
        (Some(transport_worker), Some(transport))
    } else {
        (None, None)
    };
    let (head_worker, head) = if let Some(pins) = HEAD_PINS {
        let policy = listener_policy(&options);
        let (offer, receive) = mpsc::channel(TRANSPORT_QUEUE_LIMIT);
        let head_worker = tokio::spawn(compare_observations(
            runner.clone(),
            receive,
            HEAD_OBSERVATION_LIMIT,
        ));
        let head: Arc<HeadObserver> = Arc::new(move |observation| {
            if let Ok(slot) = offer.try_reserve()
                && let Some(job) = admit_head(pins, &policy, observation)
            {
                slot.send(job);
            }
        });
        (Some(head_worker), Some(head))
    } else {
        (None, None)
    };
    let (promotion_worker, promotion) =
        if let Some((observer, receive)) = PromotionObserver::channel() {
            (
                Some(tokio::spawn(compare_observations(runner, receive, 32))),
                Some(observer),
            )
        } else {
            (None, None)
        };
    let result =
        mcp::serve_ingest_gateway_with_comparisons(options, receipts, transport, head, promotion)
            .await;
    for worker in [head_worker, transport_worker, promotion_worker]
        .into_iter()
        .flatten()
    {
        let _ = worker.await;
    }
    let _ = worker.await;
    result
}

pub(super) async fn ingest(
    database: PathBuf,
    manifest: PathBuf,
    artifact: PathBuf,
) -> ComparedData {
    if !qualification_store(&database) || !qualification_upload(&database, &manifest, &artifact) {
        return mcp::ingest_data(database, manifest, artifact).await.map(|value| (value, None));
    }
    let (offer, mut receive) = mpsc::channel(1);
    let receipts = move |observation: IngestObservation<'_>| {
        if let Some(job) = admit(&observation) {
            let _ = offer.try_send(job);
        }
    };
    let (result, promotion_jobs) =
        if let Some((observer, mut promotion_receive)) = PromotionObserver::channel() {
            let result = mcp::ingest_data_with_promotion_observer(
                database, manifest, artifact, receipts, observer,
            )
            .await;
            let jobs = std::iter::from_fn(|| promotion_receive.try_recv().ok()).collect::<Vec<_>>();
            (result, jobs)
        } else {
            (
                mcp::ingest_data_observed(database, manifest, artifact, receipts).await,
                Vec::new(),
            )
        };
    let value = result?;
    let jobs = receive.try_recv().into_iter().chain(promotion_jobs).collect();
    Ok((value, PendingComparison::new(jobs, None)))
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
        && qualification_parent(parent, root)
        && match database.symlink_metadata() {
            Ok(metadata) => metadata.is_file() && metadata.nlink() == 1,
            Err(error) => error.kind() == ErrorKind::NotFound,
        }
}

fn qualification_parent(parent: &Path, root: &Path) -> bool {
    parent.parent() == Some(root)
        && parent
            .canonicalize()
            .is_ok_and(|resolved| resolved == parent)
        && [root, parent].iter().all(|directory| {
            directory
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
        })
}

fn listener_policy(options: &IngestServeOptions) -> Value {
    json!({
        "databaseAbsolute": options.database.is_absolute(),
        "bindHost": options.bind.ip().to_string(),
        "allowedHosts": options.allowed_hosts,
        "allowedOrigins": options.allowed_origins,
    })
}

fn admit_startup(
    options: &IngestServeOptions,
) -> Option<(Comparison, Result<(), IngestServeError>)> {
    let pins = STARTUP_PINS?;
    let root = Path::new(STARTUP_ROOT?);
    let database = &options.database;
    let owned_database = if database.is_absolute() && database.file_name()? == "agent-data.sqlite" {
        database.clone()
    } else if database == Path::new("relative.sqlite") {
        std::env::current_dir().ok()?.join(database)
    } else {
        return None;
    };
    if !qualification_parent(owned_database.parent()?, root)
        || !owned_database
            .symlink_metadata()
            .is_err_and(|error| error.kind() == ErrorKind::NotFound)
    {
        return None;
    }

    let policy = listener_policy(options);
    let digest = sha256_hex(&serde_json::to_vec(&policy).ok()?);
    if !pins.split(',').any(|pin| pin == digest) {
        return None;
    }
    let native_policy = mcp::validate_ingest_gateway_policy(options);
    let listener = match &native_policy {
        Ok(()) => "loopback_configuration",
        Err(IngestServeError::RelativeDatabasePath) => "relative_database_path",
        Err(IngestServeError::NonLoopbackBind) => "non_loopback_bind",
        Err(IngestServeError::UnauthenticatedRemotePolicy) => "unauthenticated_remote_policy",
        Err(_) => return None,
    };
    Some((
        Comparison {
            role: "startup_policy",
            frame_role: "ingest_http_head_compare",
            facts: json!({"policy":policy,"request":null}),
            incumbent: json!({"listener":listener}),
        },
        native_policy,
    ))
}

async fn serve_startup_witness(
    options: IngestServeOptions,
    native_policy: Result<(), IngestServeError>,
    job: Comparison,
) -> Result<(), IngestServeError> {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        eprintln!("healthmd Agent Data ingest shadow: startup_policy unavailable");
        return mcp::serve_ingest_gateway(options).await;
    };
    if let Err(error) = native_policy {
        compare_one(&runner, job).await;
        return Err(error);
    }
    let worker = tokio::spawn(async move { compare_one(&runner, job).await });
    let result = mcp::serve_ingest_gateway(options).await;
    let _ = worker.await;
    result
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
        frame_role: "committed_ingest",
        facts: json!({"role":role,"surface":observation.surface,"manifest":STANDARD.encode(observation.manifest),
            "artifactByteCount":observation.artifact_byte_count.map(|count| count.to_string()),
            "artifactSha256":observation.measured_artifact_sha256,"partition":observation.partition}),
        incumbent: json!({"receipt": observation.receipt}),
    })
}

fn admit_transport(pins: &str, observation: IngestTransportObservation<'_>) -> Option<Comparison> {
    let IngestTransportObservation {
        method,
        path,
        headers,
        body,
        outcome,
    } = observation;
    if body.is_some_and(|bytes| bytes.len() > MAXIMUM_WITNESS_BODY_BYTES) {
        return None;
    }
    let key = json!([method, path, headers, body.map(sha256_hex)]);
    let digest = sha256_hex(&serde_json::to_vec(&key).ok()?);
    if !pins.split(',').any(|pin| pin == digest) {
        return None;
    }
    let incumbent = transport_projection(body, outcome)?;
    Some(Comparison {
        role: "transport",
        frame_role: "ingest_transport_compare",
        facts: json!({"method":method,"path":path,"headers":headers,"body":STANDARD.encode(body.unwrap_or_default())}),
        incumbent,
    })
}

fn admit_head(
    pins: &str,
    policy: &Value,
    observation: IngestHeadObservation<'_>,
) -> Option<Comparison> {
    let IngestHeadObservation {
        head,
        body,
        outcome,
    } = observation;
    let following = body.unwrap_or_default();
    // A readiness connection with no request cannot admit a comparison.
    if head.is_empty() || head.len() + following.len() > 1_048_576 {
        return None;
    }
    let admission = json!([policy, sha256_hex(head), body.map(sha256_hex)]);
    let digest = sha256_hex(&serde_json::to_vec(&admission).ok()?);
    if !pins.split(',').any(|pin| pin == digest) {
        return None;
    }
    let result = match outcome {
        Err(IngestHeadRefusal::Closed) => json!({"kind":"closed"}),
        Err(IngestHeadRefusal::Malformed) => json!({"kind":"malformed"}),
        Err(IngestHeadRefusal::Forbidden) => json!({"kind":"forbidden"}),
        Ok(transport) => {
            let mut projection = transport_projection(body, transport)?;
            projection.as_object_mut()?.remove("readLength");
            projection
        }
    };
    let snapshot = [head, following].concat();
    Some(Comparison {
        role: "head",
        frame_role: "ingest_http_head_compare",
        facts: json!({"policy":policy,"request":STANDARD.encode(snapshot)}),
        incumbent: json!({"listener":"loopback_configuration","result":result}),
    })
}

fn transport_projection(body: Option<&[u8]>, outcome: IngestTransportOutcome<'_>) -> Option<Value> {
    Some(match outcome {
        IngestTransportOutcome::TransportError {
            status,
            code,
            message,
        } => json!({
            "kind":"transport_error","status":status,"body":{"code":code,"message":message},"readLength":null
        }),
        IngestTransportOutcome::Closed { read_length } => {
            json!({"kind":"closed","readLength":read_length})
        }
        IngestTransportOutcome::Receipt {
            manifest_end,
            receipt,
        } => transport_receipt(body?, manifest_end, receipt)?,
    })
}

fn transport_receipt(body: &[u8], manifest_end: Option<usize>, receipt: &Value) -> Option<Value> {
    let rejection = receipt.pointer("/rejection/code").and_then(Value::as_str);
    if rejection == Some("manifest_incomplete") {
        return Some(
            json!({"kind":"manifest_refusal","code":"manifest_incomplete","readLength":body.len()}),
        );
    }
    let end = manifest_end?;
    let manifest: Value = serde_json::from_slice(&body[..end]).ok()?;
    // A transient store failure still reached dispatch with a valid manifest.
    if rejection == Some("transient")
        && manifest
            .pointer("/completeness/type")
            .and_then(Value::as_str)
            == Some("partial")
        && manifest
            .pointer("/completeness/finalized")
            .and_then(Value::as_bool)
            == Some(false)
    {
        return Some(json!({"kind":"manifest_refusal","code":"transient","readLength":body.len()}));
    }
    let artifact = &body[end + 1..];
    Some(json!({
        "kind":"upload","readLength":body.len(),
        "manifestSha256":manifest.get("sha256")?.as_str()?,
        "manifestByteCount":manifest.get("byte_count")?.as_u64()?,
        "artifactSha256":sha256_hex(artifact),"artifactByteCount":artifact.len()
    }))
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

async fn compare_observations(
    runner: Arc<PrivateAgentDataRunner>,
    mut receive: mpsc::Receiver<Comparison>,
    limit: usize,
) {
    for _ in 0..limit {
        let Some(job) = receive.recv().await else {
            break;
        };
        compare_one(&runner, job).await;
    }
}

async fn compare_one(runner: &PrivateAgentDataRunner, job: Comparison) {
    use std::io::Write as _;
    let label = job.role;
    let result = match runner.start(Instant::now() + STARTUP_TIMEOUT).await {
        Ok(child) => compare(child, job).await,
        Err(_) => "unavailable",
    };
    let _ = writeln!(
        std::io::stderr().lock(),
        "healthmd Agent Data ingest shadow: {label} {result}"
    );
}

async fn compare(mut child: PrivateAgentDataProcess, job: Comparison) -> &'static str {
    let deadline = Instant::now() + FRAME_TIMEOUT;
    let candidate = timeout_at(deadline, async {
        child
            .send(json!({"version":1,"role":job.frame_role}))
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
    if reply == job.incumbent {
        "match"
    } else {
        "mismatch"
    }
}
