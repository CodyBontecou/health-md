use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

use async_trait::async_trait;
use healthmd_mcp::{CallerIdentity, HealthMdApplication, JsonRpcSession, SurfaceProfile};
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{ExportResultComparison, ExportResultInstallation, Value, compare_export_result, json};

#[derive(Default)]
pub(crate) struct Fixture(pub(crate) AtomicUsize, Option<Value>);

impl Fixture {
    fn receipt(&self, id: Uuid, status: &str) -> Value {
        self.0.fetch_add(1, Ordering::Relaxed);
        match &self.1 {
            Some(outcome) => {
                let mut receipt = json!({"job_id":id,"message":"Synthetic fixture"});
                receipt
                    .as_object_mut()
                    .unwrap()
                    .extend(outcome.as_object().unwrap().clone());
                receipt
            }
            None => json!({"job_id":id,"message":"Synthetic fixture","status":status}),
        }
    }
}

#[async_trait]
impl HealthDataBackend for Fixture {
    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            source_kind: "synthetic_fixture".into(),
            transport: "in_process".into(),
            supports_queries: false,
            supports_local_file_exports: true,
            requires_foreground_source: false,
            instructions: "Synthetic fixture".into(),
        }
    }

    async fn readiness(&self, _: &CallContext) -> Result<Value, BackendError> {
        unreachable!()
    }
    async fn doctor(&self, _: &CallContext) -> Result<Value, BackendError> {
        unreachable!()
    }
    async fn query_page(
        &self,
        _: &CallContext,
        _: QueryPageRequest,
    ) -> Result<Value, BackendError> {
        unreachable!()
    }

    async fn start_export(
        &self,
        _: &CallContext,
        id: Uuid,
        _: &Value,
    ) -> Result<Value, BackendError> {
        let mut receipt = self.receipt(id, "partial_success");
        receipt["files_written"] = json!(9007199254740993_u64);
        Ok(receipt)
    }

    async fn start_raw_export(
        &self,
        _: &CallContext,
        id: Uuid,
        _: &Value,
    ) -> Result<Value, BackendError> {
        let mut receipt = self.receipt(id, "success");
        receipt["schema"] = json!("healthmd.raw_export_receipt");
        receipt["history_observation"] =
            json!({"schema":"healthmd.export_history_observation","schema_version":1});
        Ok(receipt)
    }

    async fn export_status(&self, _: &CallContext, id: Uuid) -> Result<Value, BackendError> {
        Ok(self.receipt(id, "timed_out"))
    }

    async fn resume_export(
        &self,
        _: &CallContext,
        id: Uuid,
        _: &Value,
    ) -> Result<Value, BackendError> {
        if self.1.is_some() {
            return Ok(self.receipt(id, "success"));
        }
        self.0.fetch_add(1, Ordering::Relaxed);
        Err(
            BackendError::new("synthetic_resume_refused", "Synthetic resume refused")
                .with_job_id(id),
        )
    }

    async fn cancel_export(&self, _: &CallContext, id: Uuid) -> Result<Value, BackendError> {
        Ok(self.receipt(id, "cancelled"))
    }
}

async fn rpc(session: &JsonRpcSession, id: u32, method: &str, params: Value) -> Value {
    let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
    let reply = session
        .handle(&request.to_string(), CancellationToken::new())
        .await
        .unwrap();
    serde_json::from_str(&reply).unwrap()
}

pub(crate) fn pinned_installation() -> ExportResultInstallation {
    let bundle = std::env::var_os("HEALTHMD_TEST_MCP_EXPORT_BUNDLE").unwrap();
    let pin = std::env::var("HEALTHMD_TEST_MCP_EXPORT_MANIFEST").unwrap();
    #[cfg(unix)]
    let installation = ExportResultInstallation::from_installed_bundle(Path::new(&bundle), &pin);
    #[cfg(windows)]
    let installation = ExportResultInstallation::from_installed_slot(
        Path::new(&bundle),
        &std::env::var("HEALTHMD_TEST_MCP_EXPORT_ARCHIVE").unwrap(),
        &pin,
    );
    installation.unwrap()
}

#[tokio::test]
#[ignore = "requires a pinned private installed preview"]
async fn installed_presenter_matches_native_local_export_calls() {
    let installed = pinned_installation();
    let backend = Arc::new(Fixture::default());
    let application = Arc::new(HealthMdApplication::new(
        backend.clone(),
        SurfaceProfile::LocalDirect,
    ));
    let cancel = CancellationToken::new();
    let operations = [
        "healthmd_export_files",
        "healthmd_export_raw",
        "healthmd_export_job_status",
        "healthmd_export_job_resume",
        "healthmd_export_job_cancel",
    ];
    let args = json!({"job_id":"00000000-0000-4000-8000-000000000001"});
    for apps in [false, true] {
        let local = JsonRpcSession::new(application.session(CallerIdentity::local()));
        let capabilities = if apps {
            json!({"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}})
        } else {
            json!({})
        };
        let ready = rpc(
            &local,
            1,
            "initialize",
            json!({"protocolVersion":"2025-11-25","capabilities":capabilities}),
        )
        .await;
        assert_eq!(
            ready.pointer("/result/capabilities/extensions").is_some(),
            apps
        );
        for (index, operation) in operations.into_iter().enumerate() {
            let reply = rpc(
                &local,
                2 + index as u32,
                "tools/call",
                json!({"name":operation,"arguments":args}),
            )
            .await;
            let native = reply.get("result").unwrap();
            assert_eq!(native["isError"], operation == "healthmd_export_job_resume");
            assert_eq!(native.get("structuredContent").is_some(), apps);
            assert_eq!(
                compare_export_result(&installed, operation, apps, native, &cancel).await,
                ExportResultComparison::Match
            );
            if apps && operation == "healthmd_export_raw" {
                let mut flipped = native.clone();
                flipped["isError"] = json!(true);
                assert_eq!(
                    compare_export_result(&installed, operation, apps, &flipped, &cancel).await,
                    ExportResultComparison::Mismatch
                );
                let mut crossed = native.clone();
                crossed["structuredContent"]["operation"] = json!("healthmd_export_files");
                assert_eq!(
                    compare_export_result(&installed, operation, apps, &crossed, &cancel).await,
                    ExportResultComparison::Mismatch
                );
                let cancelled = CancellationToken::new();
                cancelled.cancel();
                assert_eq!(
                    compare_export_result(&installed, operation, apps, native, &cancelled).await,
                    ExportResultComparison::Skipped
                );
            }
        }
    }

    let read_only = JsonRpcSession::new(application.session(CallerIdentity::local_read_only()));
    let denied = rpc(
        &read_only,
        1,
        "tools/call",
        json!({"name":operations[0],"arguments":args}),
    )
    .await;
    assert!(denied.get("error").is_some());
    assert_eq!(
        compare_export_result(&installed, operations[0], false, &denied, &cancel).await,
        ExportResultComparison::Unavailable
    );
    assert_eq!(backend.0.load(Ordering::Relaxed), 10);
    println!(
        "Ten sealed export presentations matched native LocalDirect with and without Apps. Crossed output, cancelled comparison, and read-only refusal passed."
    );
}

#[tokio::test]
#[ignore = "requires a pinned private installed preview"]
async fn installed_presenter_classifies_settled_native_export_outcomes() {
    let installed = pinned_installation();
    let cancel = CancellationToken::new();
    let operations = [
        "healthmd_export_files",
        "healthmd_export_raw",
        "healthmd_export_job_status",
        "healthmd_export_job_resume",
        "healthmd_export_job_cancel",
    ];
    let cases = [
        json!({"status":"success"}),
        json!({"status":"partial_success"}),
        json!({"status":"accepted"}),
        json!({"status":"preparing"}),
        json!({"status":"failure"}),
        json!({"status":"unavailable"}),
        json!({"status":"cancelled"}),
        json!({"status":"timed_out"}),
        json!({"status":"future_status"}),
        json!({"status":0}),
        json!({}),
        json!({"status":"cancelled","error":"healthmd_request_cancelled"}),
        json!({"status":"accepted","error":"healthmd_request_cancelled"}),
    ];
    let arguments = json!({"job_id":"00000000-0000-4000-8000-000000000001"});

    for (case, receipt) in cases.into_iter().enumerate() {
        let backend = Arc::new(Fixture(AtomicUsize::new(0), Some(receipt)));
        let application = Arc::new(HealthMdApplication::new(
            backend.clone(),
            SurfaceProfile::LocalDirect,
        ));
        for apps in [false, true] {
            let local = JsonRpcSession::new(application.session(CallerIdentity::local()));
            let capabilities = if apps {
                json!({"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}})
            } else {
                json!({})
            };
            let ready = rpc(
                &local,
                1,
                "initialize",
                json!({"protocolVersion":"2025-11-25","capabilities":capabilities}),
            )
            .await;
            assert_eq!(
                ready.pointer("/result/capabilities/extensions").is_some(),
                apps
            );
            for (index, operation) in operations.into_iter().enumerate() {
                let reply = rpc(
                    &local,
                    2 + index as u32,
                    "tools/call",
                    json!({"name":operation,"arguments":arguments}),
                )
                .await;
                assert_eq!(
                    compare_export_result(&installed, operation, apps, &reply["result"], &cancel).await,
                    ExportResultComparison::Match,
                    "case {case}, operation {operation}, Apps {apps}"
                );
            }
        }
        assert_eq!(backend.0.load(Ordering::Relaxed), 10);
    }
    println!("130 independent export outcome classifications matched native LocalDirect.");
}
