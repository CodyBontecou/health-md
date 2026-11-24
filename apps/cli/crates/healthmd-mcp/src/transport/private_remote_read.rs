//! Read-only operation boundary for a separately attested private OAuth preview.

use std::{
    collections::{BTreeSet, HashMap},
    io,
    sync::Arc,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt as _, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _},
    task::JoinSet,
};
use tokio_util::sync::CancellationToken;
use uuid::{Uuid, Variant};

use crate::{CallerIdentity, CallerMode, HealthMdApplication, SurfaceProfile};

const MAXIMUM_JSON_BYTES: usize = 2 * 1024 * 1024;
const FRAME_LIMIT: usize = 4 * MAXIMUM_JSON_BYTES.div_ceil(3) + 16 * 1024;
const READ_SCOPE: &str = "healthmd:read";
const MAXIMUM_ACTIVE_READS: usize = 32;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Caller {
    subject: String,
    issuer: String,
    audience: String,
    tenant: Option<String>,
    scopes: BTreeSet<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Read {
    id: u32,
    tool: String,
    arguments: String,
    caller: Caller,
    session_id: String,
    apps: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Frame {
    Call(Read),
    Cancel {
        id: u32,
    },
    MetricChartComparison {
        id: u32,
        outcome: MetricChartComparison,
    },
    QueryResultComparison {
        id: u32,
        outcome: MetricChartComparison,
    },
    Close,
}

/// Health-free observation from the already attested preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetricChartComparison {
    Match,
    Mismatch,
    Unavailable,
}

pub type MetricChartObserver = Arc<dyn Fn(MetricChartComparison) + Send + Sync>;

#[doc(hidden)]
pub use MetricChartComparison as QueryResultComparison;
#[doc(hidden)]
pub use MetricChartObserver as QueryResultObserver;

/// Select the comparison protocol for an explicitly pinned preview.
#[doc(hidden)]
pub enum ComparisonObserver {
    MetricChart(MetricChartObserver),
    QueryResult(QueryResultObserver),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ComparisonKind {
    MetricChart,
    QueryResult,
}

impl ComparisonKind {
    fn marker(self) -> &'static str {
        match self {
            Self::MetricChart => "compareMetricChart",
            Self::QueryResult => "compareQueryResult",
        }
    }
}

/// Accepts only operations from the remote profile with the configured OAuth owner.
///
/// The parent must attest the preview before opening this channel. An independently
/// supplied frame is not proof of token verification and must never be accepted
/// from a network peer.
pub struct PrivateRemoteReadPort {
    application: Arc<HealthMdApplication>,
    owner: String,
    issuer: String,
    audience: String,
    observer: Option<ComparisonObserver>,
}

impl PrivateRemoteReadPort {
    #[must_use]
    pub fn new(
        application: Arc<HealthMdApplication>,
        owner: String,
        issuer: String,
        audience: String,
    ) -> Option<Self> {
        if application.profile() != SurfaceProfile::RemoteReadOnly
            || owner.is_empty()
            || issuer.is_empty()
            || audience.is_empty()
        {
            return None;
        }
        Some(Self {
            application,
            owner,
            issuer,
            audience,
            observer: None,
        })
    }

    pub(super) fn with_comparison_observer(mut self, observer: Option<ComparisonObserver>) -> Self {
        self.observer = observer;
        self
    }

    /// Run the bounded pipe after the parent has attested and configured the child.
    /// EOF and shutdown cancel and drain owned operations.
    pub async fn serve(
        self: Arc<Self>,
        input: impl AsyncBufRead + Unpin,
        output: impl AsyncWrite + Unpin,
    ) -> io::Result<()> {
        self.serve_until(input, output, &CancellationToken::new())
            .await
    }

    pub(super) async fn serve_until(
        self: Arc<Self>,
        mut input: impl AsyncBufRead + Unpin,
        mut output: impl AsyncWrite + Unpin,
        shutdown: &CancellationToken,
    ) -> io::Result<()> {
        let mut active = HashMap::<u32, CancellationToken>::new();
        let mut tasks = JoinSet::new();
        let mut compared = HashMap::new();
        let mut frame = Vec::new();
        let mut last = 0;
        let mut result = async {
            loop {
                let limit = (FRAME_LIMIT + 1 - frame.len()) as u64;
                let mut reader = (&mut input).take(limit);
                tokio::select! {
                    () = shutdown.cancelled() => return Ok(()),
                    read = reader.read_until(b'\n', &mut frame) => {
                        if read? == 0 && frame.is_empty() {
                            return Ok(());
                        }
                        if frame.pop() != Some(b'\n') || frame.len() > FRAME_LIMIT {
                            return Err(invalid_frame());
                        }
                        let message = serde_json::from_slice(&frame).map_err(|_| invalid_frame())?;
                        frame.clear();
                        match message {
                            Frame::Close => return Ok(()),
                            Frame::Cancel { id } => {
                                if let Some(cancel) = active.get(&id) {
                                    cancel.cancel();
                                }
                            }
                            Frame::MetricChartComparison { id, outcome } | Frame::QueryResultComparison { id, outcome } => {
                                let kind = if matches!(message, Frame::MetricChartComparison { .. }) {
                                    ComparisonKind::MetricChart
                                } else {
                                    ComparisonKind::QueryResult
                                };
                                if compared.remove(&id) != Some(kind) {
                                    return Err(invalid_frame());
                                }
                                match &self.observer {
                                    Some(ComparisonObserver::MetricChart(observe) | ComparisonObserver::QueryResult(observe)) => observe(outcome),
                                    None => return Err(invalid_frame()),
                                }
                            }
                            Frame::Call(call) => {
                                let id = call.id;
                                if id <= last {
                                    return Err(invalid_frame());
                                }
                                last = id;
                                if active.len() == MAXIMUM_ACTIVE_READS {
                                    send(&mut output, &json!({"id":id,"kind":"unavailable"})).await?;
                                    continue;
                                }
                                let cancellation = shutdown.child_token();
                                active.insert(id, cancellation.clone());
                                let port = Arc::clone(&self);
                                tasks.spawn(async move { (id, port.call(call, cancellation).await) });
                            }
                        }
                    }
                    Some(reply) = tasks.join_next(), if !tasks.is_empty() => {
                        let (id, mut reply) = reply.map_err(|_| invalid_frame())?;
                        active.remove(&id);
                        if let Some(kind) = [ComparisonKind::MetricChart, ComparisonKind::QueryResult]
                            .into_iter().find(|kind| reply.get(kind.marker()).is_some())
                        {
                            if compared.len() < MAXIMUM_ACTIVE_READS {
                                compared.insert(id, kind);
                            } else {
                                reply.as_object_mut().ok_or_else(invalid_frame)?.remove(kind.marker());
                            }
                        }
                        send(&mut output, &reply).await?;
                    }
                }
            }
        }.await;
        for cancel in active.values() {
            cancel.cancel();
        }
        while let Some(completed) = tasks.join_next().await {
            if completed.is_err() && result.is_ok() {
                result = Err(invalid_frame());
            }
        }
        result
    }

    async fn call(&self, request: Read, cancellation: CancellationToken) -> Value {
        let id = request.id;
        let unavailable = || json!({"id":id,"kind":"unavailable"});
        let invalid = || json!({"id":id,"kind":"invalid_arguments"});
        let Caller {
            subject,
            issuer,
            audience,
            tenant,
            scopes,
        } = request.caller;
        if subject != self.owner
            || issuer != self.issuer
            || audience != self.audience
            || tenant.is_some()
            || !scopes.contains(READ_SCOPE)
            || !Uuid::parse_str(&request.session_id).is_ok_and(|id| {
                id.get_version_num() == 4
                    && id.get_variant() == Variant::RFC4122
                    && id.hyphenated().to_string() == request.session_id
            })
        {
            return unavailable();
        }
        if self.application.tool_catalog(Some(&request.tool)).is_err() {
            return unavailable();
        }
        if request.arguments.len() > 4 * MAXIMUM_JSON_BYTES.div_ceil(3) {
            return invalid();
        }
        let Ok(bytes) = STANDARD.decode(request.arguments) else {
            return invalid();
        };
        if bytes.len() > MAXIMUM_JSON_BYTES {
            return invalid();
        }
        let Ok(arguments) = serde_json::from_slice(&bytes) else {
            return invalid();
        };
        let caller = CallerIdentity {
            subject,
            issuer: Some(issuer),
            tenant,
            scopes,
            mode: CallerMode::OAuth,
        };
        let session = self.application.session(caller.clone());
        session.set_ui_enabled(request.apps);
        let comparison = match &self.observer {
            Some(ComparisonObserver::MetricChart(_))
                if !request.apps && request.tool == "healthmd_metric_chart" =>
            {
                Some(ComparisonKind::MetricChart)
            }
            Some(ComparisonObserver::QueryResult(_))
                if healthmd_operations::definition(&request.tool).is_some_and(|definition| {
                    definition.kind == healthmd_operations::OperationKind::Query
                }) =>
            {
                Some(ComparisonKind::QueryResult)
            }
            _ => None,
        };
        match session
            .call_tool_as(
                caller,
                &request.tool,
                arguments,
                cancellation.clone(),
                Some(request.session_id),
            )
            .await
        {
            Ok(result) => match serde_json::to_vec(&result) {
                Ok(bytes) if bytes.len() <= MAXIMUM_JSON_BYTES => {
                    let mut reply = json!({"id":id,"kind":"result","bytes":STANDARD.encode(bytes)});
                    if let Some(kind) = comparison
                        && !cancellation.is_cancelled()
                        && (kind == ComparisonKind::QueryResult || result["isError"] == false)
                    {
                        reply[kind.marker()] = Value::Bool(true);
                    }
                    reply
                }
                Ok(_) => json!({"id":id,"kind":"response_limit"}),
                Err(_) => unavailable(),
            },
            Err(error) if error.code == -32_602 => invalid(),
            Err(_) => unavailable(),
        }
    }
}

fn invalid_frame() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid private remote read frame",
    )
}

async fn send(output: &mut (impl AsyncWrite + Unpin), reply: &Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(reply).map_err(|_| invalid_frame())?;
    bytes.push(b'\n');
    output.write_all(&bytes).await?;
    output.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
    };
    use async_trait::async_trait;
    use tokio::io::{BufReader, duplex, split};

    struct Fixture;

    #[async_trait]
    impl HealthDataBackend for Fixture {
        fn capabilities(&self) -> BackendCapabilities {
            unreachable!()
        }
        async fn readiness(&self, context: &CallContext) -> Result<Value, BackendError> {
            assert_eq!(context.caller.mode, CallerMode::OAuth);
            assert_eq!(context.caller.subject, "owner");
            Ok(json!({"wide": 9007199254740993_u64}))
        }
        async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
            self.readiness(context).await
        }
        async fn query_page(
            &self,
            context: &CallContext,
            _: QueryPageRequest,
        ) -> Result<Value, BackendError> {
            assert_eq!(context.caller.subject, "owner");
            Ok(json!({"schema":"healthmd.query_response","schema_version":1,"items":[]}))
        }
    }

    #[tokio::test]
    async fn private_pipe_rejects_a_comparison_without_a_marked_reply() {
        let app = Arc::new(HealthMdApplication::new(
            Arc::new(Fixture),
            SurfaceProfile::RemoteReadOnly,
        ));
        let port = Arc::new(
            PrivateRemoteReadPort::new(app, "owner".into(), "issuer".into(), "resource".into())
                .unwrap()
                .with_comparison_observer(Some(ComparisonObserver::MetricChart(Arc::new(|_| {
                    panic!("unsolicited comparison")
                })))),
        );
        let unsolicited =
            &b"{\"kind\":\"metric_chart_comparison\",\"id\":1,\"outcome\":\"match\"}\n"[..];
        let error = port
            .serve(BufReader::new(unsolicited), tokio::io::sink())
            .await
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[tokio::test]
    async fn private_pipe_rechecks_scope_and_profile_and_preserves_exact_result_bytes() {
        let app = Arc::new(HealthMdApplication::new(
            Arc::new(Fixture),
            SurfaceProfile::RemoteReadOnly,
        ));
        let port = Arc::new(
            PrivateRemoteReadPort::new(app, "owner".into(), "issuer".into(), "resource".into())
                .unwrap(),
        );
        let (child, native) = duplex(32768);
        let (child_in, mut child_out) = split(child);
        let (native_in, native_out) = split(native);
        let owned = tokio::spawn(port.serve(BufReader::new(native_in), native_out));
        let mut replies = BufReader::new(child_in).lines();
        let mut call = json!({"kind":"call","id":1,"tool":"healthmd_status","arguments":"e30=","caller":{
            "subject":"owner","issuer":"issuer","audience":"resource","tenant":null,"scopes":["healthmd:read"]
        },"sessionId":"123e4567-e89b-42d3-a456-426614174000","apps":false});
        send(&mut child_out, &call).await.unwrap();
        let reply: Value =
            serde_json::from_str(&replies.next_line().await.unwrap().unwrap()).unwrap();
        let bytes = STANDARD.decode(reply["bytes"].as_str().unwrap()).unwrap();
        assert_eq!(reply["kind"], "result");
        assert!(str::from_utf8(&bytes).unwrap().contains("9007199254740993"));
        for (id, tool, scope) in [
            (2, "healthmd_export_raw", "healthmd:read"),
            (3, "healthmd_status", "healthmd:export"),
        ] {
            call["id"] = json!(id);
            call["tool"] = json!(tool);
            call["caller"]["scopes"] = json!([scope]);
            send(&mut child_out, &call).await.unwrap();
            let reply: Value =
                serde_json::from_str(&replies.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(reply, json!({"id":id,"kind":"unavailable"}));
        }
        send(&mut child_out, &json!({"kind":"close"}))
            .await
            .unwrap();
        owned.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn a_typed_receipt_only_accepts_one_outcome_of_its_marked_kind() {
        for crossed_kind in [true, false] {
            let app = Arc::new(HealthMdApplication::new(
                Arc::new(Fixture),
                SurfaceProfile::RemoteReadOnly,
            ));
            let (observed, mut outcomes) = tokio::sync::mpsc::channel(1);
            let port = Arc::new(
                PrivateRemoteReadPort::new(app, "owner".into(), "issuer".into(), "resource".into())
                    .unwrap()
                    .with_comparison_observer(Some(ComparisonObserver::QueryResult(Arc::new(
                        move |outcome| {
                            observed.try_send(outcome).unwrap();
                        },
                    )))),
            );
            let (child, native) = duplex(32768);
            let (child_in, mut child_out) = split(child);
            let (native_in, native_out) = split(native);
            let owned = tokio::spawn(port.serve(BufReader::new(native_in), native_out));
            let mut replies = BufReader::new(child_in).lines();
            send(&mut child_out, &json!({"kind":"call","id":1,"tool":"healthmd_workouts",
                "arguments":STANDARD.encode(r#"{"dates":{"type":"all_available"}}"#),
                "caller":{"subject":"owner","issuer":"issuer","audience":"resource","tenant":null,"scopes":["healthmd:read"]},
                "sessionId":"123e4567-e89b-42d3-a456-426614174000","apps":true
            })).await.unwrap();
            let reply: Value =
                serde_json::from_str(&replies.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(reply["compareQueryResult"], true);
            assert!(reply.get("compareMetricChart").is_none());
            let kind = if crossed_kind {
                "metric_chart_comparison"
            } else {
                "query_result_comparison"
            };
            let outcome = json!({"kind":kind,"id":1,"outcome":"match"});
            send(&mut child_out, &outcome).await.unwrap();
            if !crossed_kind {
                assert_eq!(outcomes.recv().await, Some(QueryResultComparison::Match));
                send(&mut child_out, &outcome).await.unwrap();
            }
            assert_eq!(
                owned.await.unwrap().unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
            assert!(outcomes.try_recv().is_err());
        }
    }
}
