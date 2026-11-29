use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use healthmd_operations::{
    CallContext, CallerIdentity, CallerMode, HealthDataBackend, HealthOperations, OperationLimits,
    ProgressUpdate, SurfaceProfile,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{apps, catalog, result};

pub type ApplicationLimits = OperationLimits;

/// A private planner may supply an independently verified direct query invocation.
#[cfg(feature = "private-direct-query-planner")]
#[doc(hidden)]
#[async_trait::async_trait]
pub trait DirectQueryPlanner: Send + Sync {
    async fn plan(
        &self,
        tool: &str,
        arguments: &Value,
        cancellation: &CancellationToken,
    ) -> Option<healthmd_operations::QueryInvocation>;
}

/// A private presenter may render an already authorized query outcome.
#[cfg(feature = "private-direct-query-planner")]
#[doc(hidden)]
#[async_trait::async_trait]
pub trait DirectQueryPresenter: Send + Sync {
    async fn traverse(
        &self,
        _query: &mut healthmd_operations::service::QueryExecution<'_>,
        _ui_enabled: bool,
        _cancellation: &CancellationToken,
    ) -> Option<Value> {
        None
    }

    async fn present(
        &self,
        outcome: &Value,
        is_error: bool,
        ui_enabled: bool,
        cancellation: &CancellationToken,
    ) -> Option<Value>;

    async fn present_complete_pages(
        &self,
        _pages: &[Value],
        _ui_enabled: bool,
        _cancellation: &CancellationToken,
    ) -> Option<Value> {
        None
    }
}

pub struct HealthMdApplication {
    operations: HealthOperations,
    #[cfg(feature = "private-direct-query-planner")]
    direct_query_planner: Option<Arc<dyn DirectQueryPlanner>>,
    #[cfg(feature = "private-direct-query-planner")]
    direct_query_presenter: Option<Arc<dyn DirectQueryPresenter>>,
}

impl HealthMdApplication {
    pub fn new(backend: Arc<dyn HealthDataBackend>, profile: SurfaceProfile) -> Self {
        Self {
            operations: HealthOperations::new(backend, profile),
            #[cfg(feature = "private-direct-query-planner")]
            direct_query_planner: None,
            #[cfg(feature = "private-direct-query-planner")]
            direct_query_presenter: None,
        }
    }

    #[cfg(feature = "private-direct-query-planner")]
    #[doc(hidden)]
    #[must_use]
    pub fn with_direct_query_presenter(mut self, presenter: Arc<dyn DirectQueryPresenter>) -> Self {
        if self.profile() == SurfaceProfile::LocalReadOnly {
            self.direct_query_presenter = Some(presenter);
        }
        self
    }

    #[cfg(feature = "private-direct-query-planner")]
    #[doc(hidden)]
    #[must_use]
    pub fn with_direct_query_planner(mut self, planner: Option<Arc<dyn DirectQueryPlanner>>) -> Self {
        if matches!(self.profile(), SurfaceProfile::LocalDirect | SurfaceProfile::LocalReadOnly) {
            self.direct_query_planner = planner;
        }
        self
    }

    #[must_use]
    pub fn with_limits(mut self, limits: ApplicationLimits) -> Self {
        self.operations = self.operations.with_limits(limits);
        self
    }

    pub const fn profile(&self) -> SurfaceProfile {
        self.operations.profile()
    }

    pub fn session(self: &Arc<Self>, caller: CallerIdentity) -> HealthMdSession {
        HealthMdSession {
            application: Arc::clone(self),
            caller,
            ui_enabled: AtomicBool::new(false),
        }
    }

    /// Return the complete fixed catalog or one named tool schema.
    ///
    /// # Errors
    ///
    /// Returns an error when `tool_name` is not in the fixed profile catalog.
    pub fn tool_catalog(&self, tool_name: Option<&str>) -> Result<Value, String> {
        catalog::tool_catalog(self.profile(), tool_name)
    }

    pub fn list_tools(&self, ui_enabled: bool) -> Vec<Value> {
        catalog::list(self.profile(), ui_enabled)
    }

    fn list_tools_for_caller(&self, ui_enabled: bool, caller: &CallerIdentity) -> Vec<Value> {
        let mut tools = self.list_tools(ui_enabled);
        tools.retain(|tool| {
            let Some(operation) = tool
                .get("name")
                .and_then(Value::as_str)
                .and_then(healthmd_operations::definition)
            else {
                return false;
            };
            if !operation.local_only {
                return true;
            }
            if caller.mode != CallerMode::LocalStdio {
                return false;
            }
            match operation.kind {
                healthmd_operations::OperationKind::Pairing => caller.has_scope("healthmd:pair"),
                healthmd_operations::OperationKind::Export => caller.has_scope("healthmd:export"),
                _ => true,
            }
        });
        tools
    }

    fn tool_exists_for_caller(&self, name: &str, caller: &CallerIdentity) -> bool {
        self.list_tools_for_caller(false, caller)
            .iter()
            .any(|tool| tool.get("name").and_then(Value::as_str) == Some(name))
    }
}

pub struct HealthMdSession {
    application: Arc<HealthMdApplication>,
    caller: CallerIdentity,
    ui_enabled: AtomicBool,
}

impl HealthMdSession {
    pub fn set_ui_enabled(&self, enabled: bool) {
        self.ui_enabled.store(enabled, Ordering::Release);
    }

    pub fn ui_enabled(&self) -> bool {
        self.ui_enabled.load(Ordering::Acquire)
    }

    pub fn caller(&self) -> &CallerIdentity {
        &self.caller
    }

    pub fn list_tools(&self) -> Vec<Value> {
        self.application
            .list_tools_for_caller(self.ui_enabled(), &self.caller)
    }

    pub fn list_resources(&self) -> Vec<Value> {
        if !self.ui_enabled() || self.application.profile().is_data() {
            return Vec::new();
        }
        let mut resources = vec![apps::resource_declaration()];
        if self
            .application
            .tool_exists_for_caller("healthmd_pairing_start", &self.caller)
        {
            resources.push(apps::pairing_resource_declaration());
        }
        resources
    }

    /// Read a negotiated MCP Apps resource.
    ///
    /// # Errors
    ///
    /// Returns method-not-found unless UI support was negotiated and `uri` is fixed.
    pub fn read_resource(&self, uri: &str) -> Result<Value, ApplicationError> {
        if self.ui_enabled() && !self.application.profile().is_data() && uri == apps::RESOURCE_URI {
            return Ok(apps::resource_content());
        }
        if self.ui_enabled()
            && uri == apps::PAIRING_RESOURCE_URI
            && self
                .application
                .tool_exists_for_caller("healthmd_pairing_start", &self.caller)
        {
            return Ok(apps::pairing_resource_content());
        }
        Err(ApplicationError::method_not_found("Unknown resource URI"))
    }

    pub fn instructions(&self) -> String {
        match self.application.profile() {
            SurfaceProfile::LocalReadOnly => "Use this local read-only Health.md surface for readiness and typed queries only. Pair the iPhone outside this MCP session with `healthmd direct pair`; pairing and file-export tools are unavailable here. Keep Health.md foreground on the paired iPhone. Prefer healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. Queries use only the authenticated direct iPhone channel; no Health.md cloud or Mac app is required.".to_owned(),
            SurfaceProfile::RemoteReadOnly => "Use this remote read-only Health.md surface for readiness and typed queries only. Pairing and file-export tools are unavailable; the server operator must pair its iPhone source outside MCP. Keep Health.md foreground on the paired iPhone. Prefer healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. Every query is live; there is no synchronized health-data corpus or fallback.".to_owned(),
            SurfaceProfile::DataReadOnly => "Use this read-only Health.md Agent Data surface to discover and retrieve only records permitted by the configured metric, source, date/time, detail-level, and bulk-download grant. Start with healthmd_data_catalog, then use healthmd_data_records. Health.md filters and pages stored exports but does not interpret them or modify their source.".to_owned(),
            SurfaceProfile::LocalDirect => self
                .application
                .operations
                .backend()
                .capabilities()
                .instructions,
        }
    }

    /// Execute one fixed MCP tool within this caller session.
    ///
    /// # Errors
    ///
    /// Returns a stable application error for invalid scope, arguments, cancellation, or backend
    /// failure.
    pub async fn call_tool(
        &self,
        name: &str,
        arguments: Value,
        cancellation: CancellationToken,
        session_id: Option<String>,
    ) -> Result<Value, ApplicationError> {
        self.call_tool_as(
            self.caller.clone(),
            name,
            arguments,
            cancellation,
            session_id,
        )
        .await
    }

    pub(crate) async fn call_tool_with_progress(
        &self,
        name: &str,
        arguments: Value,
        cancellation: CancellationToken,
        session_id: Option<String>,
        progress: Option<mpsc::Sender<ProgressUpdate>>,
    ) -> Result<Value, ApplicationError> {
        self.call_tool_as_with_progress(
            self.caller.clone(),
            name,
            arguments,
            cancellation,
            session_id,
            progress,
        )
        .await
    }

    /// Execute a tool with a transport-authenticated caller. HTTP adapters use this after token
    /// verification; local stdio uses the session's fixed caller through [`Self::call_tool`].
    ///
    /// # Errors
    ///
    /// Returns a stable application error for invalid scope, arguments, cancellation, or backend
    /// failure.
    pub async fn call_tool_as(
        &self,
        caller: CallerIdentity,
        name: &str,
        arguments: Value,
        cancellation: CancellationToken,
        session_id: Option<String>,
    ) -> Result<Value, ApplicationError> {
        self.call_tool_as_with_progress(caller, name, arguments, cancellation, session_id, None)
            .await
    }

    pub(crate) async fn call_tool_as_with_progress(
        &self,
        caller: CallerIdentity,
        name: &str,
        arguments: Value,
        cancellation: CancellationToken,
        session_id: Option<String>,
        progress: Option<mpsc::Sender<ProgressUpdate>>,
    ) -> Result<Value, ApplicationError> {
        if !self.application.tool_exists_for_caller(name, &caller) {
            return Err(ApplicationError::invalid_params("Unknown tool"));
        }
        if !caller.has_scope("healthmd:read") {
            return Err(ApplicationError::forbidden(
                "The caller lacks the required Health.md read scope.",
            ));
        }
        if matches!(
            name,
            "healthmd_status" | "healthmd_doctor" | "healthmd_capabilities" | "healthmd_metrics"
        ) && arguments
            .as_object()
            .is_none_or(|object| !object.is_empty())
        {
            return Err(ApplicationError::invalid_params("Invalid tool arguments"));
        }
        let context = CallContext {
            caller,
            cancellation: cancellation.clone(),
            session_id,
            progress,
        };
        match name {
            "healthmd_status" => {
                let value = cancellable_readiness(
                    self.application.operations.backend().readiness(&context),
                    &cancellation,
                )
                .await;
                Ok(value)
            }
            "healthmd_doctor" => {
                let value = cancellable_readiness(
                    self.application.operations.backend().doctor(&context),
                    &cancellation,
                )
                .await;
                Ok(value)
            }
            "healthmd_capabilities" => Ok(result::tool_result(
                capabilities_value(&self.application, &context.caller),
                false,
                None,
                Vec::new(),
            )),
            "healthmd_metrics" => Ok(result::tool_result(
                metric_catalog(),
                false,
                None,
                Vec::new(),
            )),
            "healthmd_pairing_start" => self.start_pairing(&context, &arguments).await,
            "healthmd_pairing_status" => self.pairing_status(&context, &arguments).await,
            "healthmd_export_files" => self.start_export(&context, &arguments).await,
            "healthmd_export_raw" => self.start_raw_export(&context, &arguments).await,
            "healthmd_raw_artifact_read" => self.read_raw_artifact(&context, &arguments).await,
            "healthmd_export_job_status" => self.export_status(&context, &arguments).await,
            "healthmd_export_job_resume" => self.resume_export(&context, &arguments).await,
            "healthmd_export_job_cancel" => self.cancel_export(&context, &arguments).await,
            _ => self.query(name, &arguments, &context).await,
        }
    }

    async fn query(
        &self,
        name: &str,
        arguments: &Value,
        context: &CallContext,
    ) -> Result<Value, ApplicationError> {
        #[cfg(feature = "private-direct-query-planner")]
        let planned = if let Some(planner) = &self.application.direct_query_planner {
            let planned = planner.plan(name, arguments, &context.cancellation).await;
            if context.cancellation.is_cancelled() {
                return Ok(result::query_tool_result(
                    result::cancelled(None), true, self.ui_enabled(), false,
                ));
            }
            planned
        } else {
            None
        };
        #[cfg(not(feature = "private-direct-query-planner"))]
        let planned = None;
        let invocation = match planned {
            Some(invocation) => invocation,
            None => catalog::query_invocation(name, arguments)
                .map_err(|_| ApplicationError::invalid_params("Invalid tool arguments"))?,
        };
        #[cfg(feature = "private-direct-query-planner")]
        let presenter = self.application.direct_query_presenter.as_ref()
            .filter(|_| name == "healthmd_query");
        #[allow(unused_mut)]
        let mut execution = self.application.operations.start_query(context, invocation);
        #[cfg(feature = "private-direct-query-planner")]
        if execution.all_pages() && let Some(presenter) = presenter {
            let ui = self.ui_enabled();
            let candidate = presenter.traverse(&mut execution, ui, &context.cancellation).await;
            if let Some(value) = self.finish_private_presentation(candidate, ui, &context.cancellation) {
                return Ok(value);
            }
        }
        let traversal = tokio::select! {
            result = execution.finish() => result,
            () = context.cancellation.cancelled() => return Ok(result::query_tool_result(
                result::cancelled(None), true, self.ui_enabled(), false,
            )),
        };
        #[cfg(feature = "private-direct-query-planner")]
        let presenter = if let (Some(presenter), Some(pages)) = (
            presenter,
            traversal.as_ref().ok().and_then(|traversal| traversal.complete_pages()),
        ) {
            let ui = self.ui_enabled();
            let candidate = presenter
                .present_complete_pages(pages, ui, &context.cancellation)
                .await;
            if let Some(value) = self.finish_private_presentation(candidate, ui, &context.cancellation) {
                return Ok(value);
            }
            None
        } else {
            presenter
        };
        let (value, is_error) = match traversal.and_then(|traversal| traversal.into_outcome()) {
            Ok(value) => (value, false),
            Err(error) => {
                let value = if error.code == "healthmd_request_cancelled" {
                    result::cancelled(None)
                } else {
                    result::backend_error(&error)
                };
                (value, true)
            }
        };
        #[cfg(feature = "private-direct-query-planner")]
        if let Some(presenter) = presenter {
            let ui = self.ui_enabled();
            let candidate = presenter
                .present(&value, is_error, ui, &context.cancellation)
                .await;
            if let Some(value) = self.finish_private_presentation(candidate, ui, &context.cancellation) {
                return Ok(value);
            }
        }
        Ok(result::query_tool_result(
            value,
            is_error,
            self.ui_enabled(),
            !is_error && !self.ui_enabled() && name == "healthmd_metric_chart",
        ))
    }

    #[cfg(feature = "private-direct-query-planner")]
    fn finish_private_presentation(
        &self,
        candidate: Option<Value>,
        ui: bool,
        cancellation: &CancellationToken,
    ) -> Option<Value> {
        if cancellation.is_cancelled() {
            return Some(result::query_tool_result(
                result::cancelled(None), true, self.ui_enabled(), false,
            ));
        }
        candidate.filter(|_| self.ui_enabled() == ui)
    }

    async fn start_pairing(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_pairing(&context.caller)?;
        let timeout_seconds = pairing_timeout_seconds(arguments)
            .map_err(|()| ApplicationError::invalid_params("Invalid tool arguments"))?;
        if context.cancellation.is_cancelled() {
            return Ok(result::tool_result(
                result::cancelled(None),
                true,
                None,
                Vec::new(),
            ));
        }
        let response = tokio::select! {
            response = self
                .application
                .operations
                .backend()
                .start_pairing(context, timeout_seconds) => response,
            () = context.cancellation.cancelled() => return Ok(result::tool_result(
                result::cancelled(None), true, None, Vec::new(),
            )),
        };
        Ok(match response {
            Ok(started) => result::pairing_start_tool_result(started.receipt, started.qr_png),
            Err(error) => {
                result::tool_result(result::backend_error(&error), true, None, Vec::new())
            }
        })
    }

    async fn pairing_status(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_pairing(&context.caller)?;
        let pairing_session_id = pairing_session_id(arguments)
            .map_err(|()| ApplicationError::invalid_params("Invalid tool arguments"))?;
        if context.cancellation.is_cancelled() {
            return Ok(result::tool_result(
                result::cancelled(None),
                true,
                None,
                Vec::new(),
            ));
        }
        let value = self
            .application
            .operations
            .backend()
            .pairing_status(context, pairing_session_id)
            .await;
        Ok(match value {
            Ok(value) => {
                let is_error = matches!(
                    value.get("status").and_then(Value::as_str),
                    Some("timed_out" | "failed")
                );
                result::tool_result(value, is_error, None, Vec::new())
            }
            Err(error) => {
                result::tool_result(result::backend_error(&error), true, None, Vec::new())
            }
        })
    }

    async fn start_export(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_export(&context.caller)?;
        let job_id = Uuid::new_v4();
        let value = tokio::select! {
            response = self.application.operations.backend().start_export(context, job_id, arguments) => {
                match response {
                    Ok(value) => value,
                    Err(error) if error.code == "healthmd_request_cancelled" => {
                        result::cancelled(Some(job_id))
                    }
                    Err(error) => export_error_value(&error, job_id),
                }
            },
            () = context.cancellation.cancelled() => result::cancelled(Some(job_id)),
        };
        let is_error = !matches!(
            value.get("status").and_then(Value::as_str),
            Some("success" | "partial_success" | "accepted" | "preparing")
        );
        Ok(result::export_tool_result(
            "healthmd_export_files",
            value,
            is_error,
            self.ui_enabled(),
        ))
    }

    async fn start_raw_export(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_export(&context.caller)?;
        let job_id = Uuid::new_v4();
        let value = tokio::select! {
            response = self.application.operations.backend().start_raw_export(context, job_id, arguments) => {
                match response {
                    Ok(value) => value,
                    Err(error) if error.code == "healthmd_request_cancelled" => {
                        result::cancelled(Some(job_id))
                    }
                    Err(error) => export_error_value(&error, job_id),
                }
            },
            () = context.cancellation.cancelled() => result::cancelled(Some(job_id)),
        };
        let is_error = !matches!(
            value.get("status").and_then(Value::as_str),
            Some("success" | "partial_success" | "accepted" | "preparing")
        );
        Ok(result::export_tool_result(
            "healthmd_export_raw",
            value,
            is_error,
            self.ui_enabled(),
        ))
    }

    async fn read_raw_artifact(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_export(&context.caller)?;
        if context.cancellation.is_cancelled() {
            return Ok(result::tool_result(
                result::cancelled(None),
                true,
                None,
                Vec::new(),
            ));
        }
        let value = self
            .application
            .operations
            .backend()
            .read_raw_artifact(context, arguments)
            .await;
        Ok(match value {
            Ok(value) => result::tool_result(value, false, None, Vec::new()),
            Err(error) => {
                result::tool_result(result::backend_error(&error), true, None, Vec::new())
            }
        })
    }

    async fn export_status(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_export(&context.caller)?;
        let (job_id, _) = catalog::job_id(arguments, false)
            .map_err(|_| ApplicationError::invalid_params("Invalid tool arguments"))?;
        let value = self
            .application
            .operations
            .backend()
            .export_status(context, job_id)
            .await
            .unwrap_or_else(|error| export_error_value(&error, job_id));
        let is_error = matches!(
            value.get("status").and_then(Value::as_str),
            Some("failure" | "unavailable")
        );
        Ok(result::export_tool_result(
            "healthmd_export_job_status",
            value,
            is_error,
            self.ui_enabled(),
        ))
    }

    async fn resume_export(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_export(&context.caller)?;
        let (job_id, _) = catalog::job_id(arguments, true)
            .map_err(|_| ApplicationError::invalid_params("Invalid tool arguments"))?;
        let value = tokio::select! {
            response = self.application.operations.backend().resume_export(context, job_id, arguments) => {
                match response {
                    Ok(value) => value,
                    Err(error) if error.code == "healthmd_request_cancelled" => {
                        result::cancelled(Some(job_id))
                    }
                    Err(error) => export_error_value(&error, job_id),
                }
            },
            () = context.cancellation.cancelled() => result::cancelled(Some(job_id)),
        };
        let is_error = !matches!(
            value.get("status").and_then(Value::as_str),
            Some("success" | "partial_success")
        );
        Ok(result::export_tool_result(
            "healthmd_export_job_resume",
            value,
            is_error,
            self.ui_enabled(),
        ))
    }

    async fn cancel_export(
        &self,
        context: &CallContext,
        arguments: &Value,
    ) -> Result<Value, ApplicationError> {
        self.require_local_export(&context.caller)?;
        let (job_id, _) = catalog::job_id(arguments, false)
            .map_err(|_| ApplicationError::invalid_params("Invalid tool arguments"))?;
        let value = tokio::select! {
            response = self.application.operations.backend().cancel_export(context, job_id) => {
                match response {
                    Ok(value) => value,
                    Err(error) if error.code == "healthmd_request_cancelled" => {
                        result::cancelled(Some(job_id))
                    }
                    Err(error) => export_error_value(&error, job_id),
                }
            },
            () = context.cancellation.cancelled() => result::cancelled(Some(job_id)),
        };
        let is_error = value.get("error").and_then(Value::as_str)
            == Some("healthmd_request_cancelled")
            || !matches!(
                value.get("status").and_then(Value::as_str),
                Some("cancelled" | "accepted")
            );
        Ok(result::export_tool_result(
            "healthmd_export_job_cancel",
            value,
            is_error,
            self.ui_enabled(),
        ))
    }

    fn require_local_pairing(&self, caller: &CallerIdentity) -> Result<(), ApplicationError> {
        if self.application.profile() == SurfaceProfile::LocalDirect
            && caller.mode == CallerMode::LocalStdio
            && caller.has_scope("healthmd:pair")
        {
            Ok(())
        } else {
            Err(ApplicationError::invalid_params("Unknown tool"))
        }
    }

    fn require_local_export(&self, caller: &CallerIdentity) -> Result<(), ApplicationError> {
        if self.application.profile().exposes_local_exports()
            && self
                .application
                .operations
                .backend()
                .capabilities()
                .supports_local_file_exports
            && caller.has_scope("healthmd:export")
        {
            Ok(())
        } else {
            Err(ApplicationError::invalid_params("Unknown tool"))
        }
    }
}

async fn cancellable_readiness<F>(future: F, cancellation: &CancellationToken) -> Value
where
    F: Future<Output = Result<Value, crate::BackendError>>,
{
    tokio::select! {
        response = future => match response {
            Ok(value) => result::tool_result(value, false, None, Vec::new()),
            Err(error) => result::tool_result(result::backend_error(&error), true, None, Vec::new()),
        },
        () = cancellation.cancelled() => result::tool_result(
            result::cancelled(None), true, None, Vec::new(),
        ),
    }
}

fn pairing_timeout_seconds(arguments: &Value) -> Result<u64, ()> {
    let object = arguments.as_object().ok_or(())?;
    if object.keys().any(|key| key != "timeout_seconds") {
        return Err(());
    }
    let timeout = match object.get("timeout_seconds") {
        Some(value) => value.as_u64().ok_or(())?,
        None => healthmd_operations::limits::DEFAULT_PAIRING_TIMEOUT_SECONDS,
    };
    if (healthmd_operations::limits::MINIMUM_PAIRING_TIMEOUT_SECONDS
        ..=healthmd_operations::limits::MAXIMUM_PAIRING_TIMEOUT_SECONDS)
        .contains(&timeout)
    {
        Ok(timeout)
    } else {
        Err(())
    }
}

fn pairing_session_id(arguments: &Value) -> Result<Uuid, ()> {
    let object = arguments.as_object().ok_or(())?;
    if object.len() != 1 || !object.contains_key("pairing_session_id") {
        return Err(());
    }
    object
        .get("pairing_session_id")
        .and_then(Value::as_str)
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or(())
}

fn capabilities_value(application: &HealthMdApplication, caller: &CallerIdentity) -> Value {
    let backend = application.operations.backend().capabilities();
    let supports_local_pairing = application.profile() == SurfaceProfile::LocalDirect
        && caller.mode == CallerMode::LocalStdio
        && caller.has_scope("healthmd:pair");
    let supports_local_file_exports = application.profile().exposes_local_exports()
        && caller.mode == CallerMode::LocalStdio
        && caller.has_scope("healthmd:export")
        && backend.supports_local_file_exports;
    let mut result_fallbacks = vec![
        "authoritative_json",
        "text",
        "png_metric_chart",
        "mcp_app_html",
    ];
    if supports_local_pairing {
        result_fallbacks.push("png_pairing_qr");
    }
    json!({
        "schema": "healthmd.mcp_capabilities",
        "schema_version": 1,
        "surface_profile": application.profile().wire_name(),
        "source_kind": backend.source_kind,
        "transport": backend.transport,
        "iphone_must_be_foreground": backend.requires_foreground_source,
        "requires_foreground_source": backend.requires_foreground_source,
        "supports_queries": backend.supports_queries,
        "supports_local_pairing": supports_local_pairing,
        "supports_local_file_exports": supports_local_file_exports,
        "supports_local_raw_exports": supports_local_file_exports,
        "raw_export": {
            "scope": "all_public_authorized",
            "artifact_access": "job_bound_bounded_base64_chunks",
            "arbitrary_file_read": false,
            "remote_available": false
        },
        "operations": application
            .list_tools_for_caller(false, caller)
            .into_iter()
            .filter_map(|tool| tool.get("name").and_then(Value::as_str).map(str::to_owned))
            .collect::<Vec<_>>(),
        "query_tool_guidance": {
            "typed_tools_are_preferred": true,
            "sleep": "healthmd_sleep_sessions",
            "workouts": "healthmd_workouts",
            "metric_series": "healthmd_metric_chart",
            "coverage": "healthmd_coverage",
            "advanced_fallback": "healthmd_query",
            "schema_command": "healthmd mcp schema <tool-name>",
            "shell_extract_is_not_typed_query": true,
            "minimal_sleep_arguments": {
                "dates": {
                    "type": "exact",
                    "range": {
                        "start_date": "2026-07-22",
                        "end_date": "2026-07-28"
                    }
                },
                "all_pages": true
            },
            "example_dates_are_illustrative": true
        },
        "query_limits": {
            "maximum_days_per_request": healthmd_operations::limits::MAXIMUM_QUERY_DAYS,
            "maximum_metric_ids": healthmd_operations::limits::MAXIMUM_METRIC_IDS,
            "maximum_page_items": healthmd_operations::limits::MAXIMUM_PAGE_ITEMS,
            "maximum_page_bytes": healthmd_operations::limits::MAXIMUM_PAGE_BYTES,
            "maximum_all_pages": application.operations.limits().maximum_traversal_pages,
            "maximum_aggregate_bytes": application.operations.limits().maximum_traversal_bytes,
            "all_available_is_logically_unbounded": true
        },
        "result_fallbacks": result_fallbacks
    })
}

fn metric_catalog() -> Value {
    let registry: Value = serde_json::from_str(include_str!("../assets/metric-registry-v1.json"))
        .expect("embedded metric registry");
    let metrics: Vec<Value> = registry
        .get("metrics")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|metric| metric.pointer("/apple/status").and_then(Value::as_str) == Some("backed"))
        .map(|metric| {
            let apple = metric.get("apple").unwrap_or(&Value::Null);
            json!({
                "metric_id": metric.get("semantic_id"),
                "display_name": metric.get("reference_name"),
                "category": apple.get("category_id"),
                "unit": apple.get("unit"),
                "default_enabled": apple.get("default_enabled"),
                "status": apple.get("status"),
                "availability_key": apple.get("availability_key")
            })
        })
        .collect();
    json!({
        "schema": "healthmd.metric_catalog",
        "schema_version": 1,
        "registry_version": registry.get("registry_version"),
        "metrics": metrics
    })
}

fn export_error_value(error: &crate::BackendError, job_id: Uuid) -> Value {
    let mut value = result::backend_error(error);
    value["job_id"] = json!(job_id);
    value["status"] = Value::String(
        match error.code.as_str() {
            "healthmd_export_paused" => "timed_out",
            "healthmd_cancellation_pending" => "accepted",
            "healthmd_job_expired" | "healthmd_job_terminal" => "unavailable",
            _ => "failure",
        }
        .to_owned(),
    );
    value
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApplicationError {
    pub code: i64,
    pub message: &'static str,
}

impl ApplicationError {
    const fn invalid_params(message: &'static str) -> Self {
        Self {
            code: -32_602,
            message,
        }
    }

    const fn method_not_found(message: &'static str) -> Self {
        Self {
            code: -32_601,
            message,
        }
    }

    const fn forbidden(message: &'static str) -> Self {
        Self {
            code: -32_003,
            message,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{collections::VecDeque, sync::Mutex};

    use async_trait::async_trait;

    use super::*;
    use crate::{BackendCapabilities, BackendError, QueryPageRequest};

    struct ScriptedBackend {
        pages: Mutex<VecDeque<Result<Value, BackendError>>>,
        requests: Mutex<Vec<QueryPageRequest>>,
    }

    impl ScriptedBackend {
        fn new(pages: impl IntoIterator<Item = Result<Value, BackendError>>) -> Arc<Self> {
            Arc::new(Self {
                pages: Mutex::new(pages.into_iter().collect()),
                requests: Mutex::new(Vec::new()),
            })
        }
    }

    #[async_trait]
    impl HealthDataBackend for ScriptedBackend {
        fn capabilities(&self) -> BackendCapabilities {
            BackendCapabilities {
                source_kind: "fixture".to_owned(),
                transport: "fixture".to_owned(),
                supports_queries: true,
                supports_local_file_exports: false,
                requires_foreground_source: false,
                instructions: "Use the Health.md fixture.".to_owned(),
            }
        }

        async fn readiness(&self, _context: &CallContext) -> Result<Value, BackendError> {
            Ok(json!({"schema":"healthmd.readiness","schema_version":1,"ready":true}))
        }

        async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
            self.readiness(context).await
        }

        async fn query_page(
            &self,
            _context: &CallContext,
            request: QueryPageRequest,
        ) -> Result<Value, BackendError> {
            self.requests.lock().unwrap().push(request);
            self.pages
                .lock()
                .unwrap()
                .pop_front()
                .expect("scripted query page")
        }
    }

    struct RawFixtureBackend {
        started: Mutex<Option<(Uuid, Value)>>,
    }

    impl RawFixtureBackend {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                started: Mutex::new(None),
            })
        }
    }

    #[async_trait]
    impl HealthDataBackend for RawFixtureBackend {
        fn capabilities(&self) -> BackendCapabilities {
            BackendCapabilities {
                source_kind: "fixture".to_owned(),
                transport: "fixture".to_owned(),
                supports_queries: true,
                supports_local_file_exports: true,
                requires_foreground_source: false,
                instructions: "Use the fixture.".to_owned(),
            }
        }

        async fn readiness(&self, _context: &CallContext) -> Result<Value, BackendError> {
            Ok(json!({"ready": true}))
        }

        async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
            self.readiness(context).await
        }

        async fn query_page(
            &self,
            _context: &CallContext,
            _request: QueryPageRequest,
        ) -> Result<Value, BackendError> {
            Ok(page(0, None))
        }

        async fn start_raw_export(
            &self,
            _context: &CallContext,
            job_id: Uuid,
            arguments: &Value,
        ) -> Result<Value, BackendError> {
            *self.started.lock().unwrap() = Some((job_id, arguments.clone()));
            Ok(json!({
                "schema": "healthmd.raw_export_receipt",
                "schema_version": 1,
                "job_id": job_id,
                "status": "success"
            }))
        }

        async fn read_raw_artifact(
            &self,
            _context: &CallContext,
            arguments: &Value,
        ) -> Result<Value, BackendError> {
            Ok(json!({
                "schema": "healthmd.raw_artifact_chunk",
                "schema_version": 1,
                "job_id": arguments["job_id"],
                "chunk": {"offset": 0, "next_offset": 2, "eof": true, "encoding": "base64", "data": "e30="}
            }))
        }
    }

    struct PairingFixtureBackend {
        timeout: Mutex<Option<u64>>,
        pairing_session_id: Uuid,
        block_start: bool,
    }

    impl PairingFixtureBackend {
        fn new(pairing_session_id: Uuid) -> Arc<Self> {
            Arc::new(Self {
                timeout: Mutex::new(None),
                pairing_session_id,
                block_start: false,
            })
        }

        fn blocking() -> Arc<Self> {
            Arc::new(Self {
                timeout: Mutex::new(None),
                pairing_session_id: Uuid::new_v4(),
                block_start: true,
            })
        }
    }

    #[async_trait]
    impl HealthDataBackend for PairingFixtureBackend {
        fn capabilities(&self) -> BackendCapabilities {
            BackendCapabilities {
                source_kind: "fixture".to_owned(),
                transport: "fixture".to_owned(),
                supports_queries: true,
                supports_local_file_exports: false,
                requires_foreground_source: false,
                instructions: "Use the fixture.".to_owned(),
            }
        }

        async fn readiness(&self, _context: &CallContext) -> Result<Value, BackendError> {
            Ok(json!({"ready": true}))
        }

        async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
            self.readiness(context).await
        }

        async fn query_page(
            &self,
            _context: &CallContext,
            _request: QueryPageRequest,
        ) -> Result<Value, BackendError> {
            Ok(page(0, None))
        }

        async fn start_pairing(
            &self,
            _context: &CallContext,
            timeout_seconds: u64,
        ) -> Result<healthmd_operations::PairingStartResult, BackendError> {
            *self.timeout.lock().unwrap() = Some(timeout_seconds);
            if self.block_start {
                std::future::pending::<()>().await;
            }
            Ok(healthmd_operations::PairingStartResult {
                receipt: json!({
                    "schema": "healthmd.pairing_session",
                    "schema_version": 1,
                    "pairing_session_id": self.pairing_session_id,
                    "status": "waiting_for_scan"
                }),
                qr_png: b"\x89PNG\r\n\x1a\nfixture-secret".to_vec(),
            })
        }

        async fn pairing_status(
            &self,
            _context: &CallContext,
            pairing_session_id: Uuid,
        ) -> Result<Value, BackendError> {
            assert_eq!(pairing_session_id, self.pairing_session_id);
            Ok(json!({
                "schema": "healthmd.pairing_session",
                "schema_version": 1,
                "pairing_session_id": pairing_session_id,
                "status": "paired"
            }))
        }
    }

    fn raw_query_arguments(all_pages: bool) -> Value {
        json!({
            "request": {
                "schema": "healthmd.query_request",
                "schema_version": 1,
                "operation": {"type": "coverage"},
                "dates": {"type": "all_available"},
                "metrics": {"type": "explicit", "metric_ids": ["steps"]},
                "sources": {"type": "all_available"},
                "page": {"max_items": 25, "max_bytes": 262_144, "cursor": null}
            },
            "all_pages": all_pages
        })
    }

    fn page(items: usize, next_cursor: Option<&str>) -> Value {
        json!({
            "schema": "healthmd.query_response",
            "schema_version": 1,
            "items": (0..items).map(|index| json!({"index": index})).collect::<Vec<_>>(),
            "next_cursor": next_cursor
        })
    }

    fn local_tool_calls() -> Vec<(&'static str, Value)> {
        vec![
            ("healthmd_pairing_start", json!({})),
            (
                "healthmd_pairing_status",
                json!({"pairing_session_id": Uuid::new_v4()}),
            ),
            ("healthmd_export_files", json!({})),
            ("healthmd_export_raw", json!({})),
            ("healthmd_raw_artifact_read", json!({})),
            ("healthmd_export_job_status", json!({})),
            ("healthmd_export_job_resume", json!({})),
            ("healthmd_export_job_cancel", json!({})),
        ]
    }

    #[tokio::test]
    async fn local_raw_export_is_approval_gated_and_artifact_reads_are_job_bound() {
        let backend = RawFixtureBackend::new();
        let application = Arc::new(HealthMdApplication::new(
            backend.clone(),
            SurfaceProfile::LocalDirect,
        ));
        let session = application.session(CallerIdentity::local());
        let tools = session.list_tools();
        assert_eq!(tools.len(), 21);
        let export = tools
            .iter()
            .find(|tool| tool["name"] == "healthmd_export_raw")
            .unwrap();
        assert_eq!(
            export.pointer("/_meta/anthropic~1requiresUserInteraction"),
            Some(&json!(true))
        );
        assert_eq!(
            export.pointer("/annotations/readOnlyHint"),
            Some(&json!(false))
        );
        let read = tools
            .iter()
            .find(|tool| tool["name"] == "healthmd_raw_artifact_read")
            .unwrap();
        assert_eq!(
            read.pointer("/annotations/readOnlyHint"),
            Some(&json!(true))
        );

        let arguments = json!({
            "scope": "all_public_authorized",
            "date_selection": "all_available",
            "format": "json"
        });
        let result = session
            .call_tool(
                "healthmd_export_raw",
                arguments.clone(),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        assert_eq!(result["isError"], false);
        let (job_id, captured) = backend.started.lock().unwrap().clone().unwrap();
        assert_eq!(captured, arguments);

        let chunk = session
            .call_tool(
                "healthmd_raw_artifact_read",
                json!({"job_id": job_id}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        let body: Value =
            serde_json::from_str(chunk["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["schema"], "healthmd.raw_artifact_chunk");
        assert_eq!(body["job_id"], job_id.to_string());
    }

    #[tokio::test]
    async fn local_pairing_returns_an_image_without_exposing_its_secret_as_text() {
        let pairing_session_id = Uuid::new_v4();
        let backend = PairingFixtureBackend::new(pairing_session_id);
        let application = Arc::new(HealthMdApplication::new(
            backend.clone(),
            SurfaceProfile::LocalDirect,
        ));
        let session = application.session(CallerIdentity::local());
        session.set_ui_enabled(true);
        assert_eq!(session.list_tools().len(), 21);
        assert_eq!(session.list_resources().len(), 2);
        let pairing_tool = session
            .list_tools()
            .into_iter()
            .find(|tool| tool["name"] == "healthmd_pairing_start")
            .unwrap();
        assert_eq!(
            pairing_tool.pointer("/_meta/ui/resourceUri"),
            Some(&json!(apps::PAIRING_RESOURCE_URI))
        );
        let pairing_status_tool = session
            .list_tools()
            .into_iter()
            .find(|tool| tool["name"] == "healthmd_pairing_status")
            .unwrap();
        assert!(pairing_status_tool.pointer("/_meta/ui").is_none());
        let pairing_resource = session.read_resource(apps::PAIRING_RESOURCE_URI).unwrap();
        let pairing_html = pairing_resource["text"].as_str().unwrap();
        assert!(pairing_html.contains("ui/notifications/tool-result"));
        assert!(!pairing_html.contains("healthmd://"));

        let result = session
            .call_tool(
                "healthmd_pairing_start",
                json!({}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        assert_eq!(backend.timeout.lock().unwrap().as_ref(), Some(&180));
        assert_eq!(result.pointer("/content/1/type"), Some(&json!("image")));
        assert_eq!(
            result.pointer("/content/1/mimeType"),
            Some(&json!("image/png"))
        );
        assert!(result.get("structuredContent").is_none());
        let text = result.pointer("/content/0/text").unwrap().as_str().unwrap();
        assert!(!text.contains("fixture-secret"));
        assert!(!text.contains("healthmd://"));

        let status = session
            .call_tool(
                "healthmd_pairing_status",
                json!({"pairing_session_id": pairing_session_id}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        assert_eq!(status["isError"], false);
        assert!(
            status["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("paired")
        );

        let error = session
            .call_tool(
                "healthmd_pairing_start",
                json!({"timeout_seconds": 29}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap_err();
        assert_eq!(error.message, "Invalid tool arguments");
    }

    #[tokio::test]
    async fn pairing_start_observes_cancellation_while_backend_startup_is_pending() {
        let application = Arc::new(HealthMdApplication::new(
            PairingFixtureBackend::blocking(),
            SurfaceProfile::LocalDirect,
        ));
        let session = application.session(CallerIdentity::local());
        let cancellation = CancellationToken::new();
        let cancelling = cancellation.clone();
        let call = session.call_tool("healthmd_pairing_start", json!({}), cancellation, None);
        let cancel = async move {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            cancelling.cancel();
        };
        let (result, ()) = tokio::join!(call, cancel);
        let result = result.unwrap();
        let text: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(text["error"], "healthmd_request_cancelled");
        assert_eq!(result["isError"], true);
    }

    #[tokio::test]
    async fn pairing_requires_local_stdio_even_with_local_profile_and_scope() {
        let backend = PairingFixtureBackend::new(Uuid::new_v4());
        let application = Arc::new(HealthMdApplication::new(
            backend,
            SurfaceProfile::LocalDirect,
        ));
        let mut caller = CallerIdentity::local();
        caller.mode = CallerMode::LocalHttp;
        let session = application.session(caller);
        session.set_ui_enabled(true);
        assert_eq!(session.list_tools().len(), 13);
        assert_eq!(session.list_resources().len(), 1);
        assert!(session.read_resource(apps::PAIRING_RESOURCE_URI).is_err());
        assert!(session.list_tools().iter().all(|tool| {
            !tool["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("healthmd_pairing_"))
        }));
        let capabilities = session
            .call_tool(
                "healthmd_capabilities",
                json!({}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        let capabilities: Value =
            serde_json::from_str(capabilities["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(capabilities["supports_local_pairing"], false);
        assert!(
            capabilities["operations"]
                .as_array()
                .unwrap()
                .iter()
                .all(|name| {
                    !name
                        .as_str()
                        .is_some_and(|name| name.starts_with("healthmd_pairing_"))
                })
        );

        let error = session
            .call_tool(
                "healthmd_pairing_start",
                json!({}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap_err();
        assert_eq!(error.message, "Unknown tool");

        let mut no_pair_scope = CallerIdentity::local();
        no_pair_scope.scopes.remove("healthmd:pair");
        let session = application.session(no_pair_scope);
        session.set_ui_enabled(true);
        assert_eq!(session.list_resources().len(), 1);
        assert!(session.read_resource(apps::PAIRING_RESOURCE_URI).is_err());
        assert!(session.list_tools().iter().all(|tool| {
            !tool["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("healthmd_pairing_"))
        }));
        let error = session
            .call_tool(
                "healthmd_pairing_start",
                json!({}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap_err();
        assert_eq!(error.message, "Unknown tool");
    }

    #[tokio::test]
    async fn remote_profile_traverses_cursors_without_exposing_local_operations() {
        let backend = ScriptedBackend::new([Ok(page(2, Some("opaque-a"))), Ok(page(3, None))]);
        let application = Arc::new(HealthMdApplication::new(
            backend.clone(),
            SurfaceProfile::RemoteReadOnly,
        ));
        let session = application.session(CallerIdentity::loopback());
        assert_eq!(session.list_tools().len(), 13);
        assert!(session.list_tools().iter().all(|tool| {
            !tool["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("healthmd_export_"))
        }));

        let result = session
            .call_tool(
                "healthmd_query",
                raw_query_arguments(true),
                CancellationToken::new(),
                Some("test-session".to_owned()),
            )
            .await
            .unwrap();
        let text: Value = serde_json::from_str(
            result
                .pointer("/content/0/text")
                .and_then(Value::as_str)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(text.pointer("/receipt/page_count"), Some(&json!(2)));
        assert_eq!(text.pointer("/receipt/item_count"), Some(&json!(5)));
        let requests = backend.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(
            requests[1].query.pointer("/page/cursor"),
            Some(&json!("opaque-a"))
        );
    }

    #[tokio::test]
    async fn resumed_traversal_never_resubmits_a_nonadvancing_cursor() {
        let backend = ScriptedBackend::new([Ok(page(1, Some("opaque-resume")))]);
        let application = Arc::new(HealthMdApplication::new(
            backend.clone(),
            SurfaceProfile::RemoteReadOnly,
        ));
        let session = application.session(CallerIdentity::loopback());
        let mut arguments = raw_query_arguments(true);
        arguments["request"]["page"]["cursor"] = json!("opaque-resume");

        let result = session
            .call_tool(
                "healthmd_query",
                arguments,
                CancellationToken::new(),
                Some("resumed-session".to_owned()),
            )
            .await
            .unwrap();
        let text: Value = serde_json::from_str(
            result
                .pointer("/content/0/text")
                .and_then(Value::as_str)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(text["error"], "healthmd_protocol_error");
        assert_eq!(result["isError"], true);
        let requests = backend.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(
            requests[0].query.pointer("/page/cursor"),
            Some(&json!("opaque-resume"))
        );
    }

    #[tokio::test]
    async fn backend_wait_cancellation_uses_the_canonical_local_outcome() {
        let backend = ScriptedBackend::new([Err(BackendError::new(
            "healthmd_request_cancelled",
            "The local direct mobile wait was cancelled.",
        ))]);
        let application = Arc::new(HealthMdApplication::new(
            backend,
            SurfaceProfile::RemoteReadOnly,
        ));
        let session = application.session(CallerIdentity::loopback());
        let result = session
            .call_tool(
                "healthmd_query",
                raw_query_arguments(false),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        let text: Value = serde_json::from_str(
            result
                .pointer("/content/0/text")
                .and_then(Value::as_str)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(text["error"], "healthmd_request_cancelled");
        assert_eq!(text["status"], "cancelled");
        assert_eq!(text["operation_outcome"], "cancelled");
        assert_eq!(result["isError"], true);
    }

    #[cfg(feature = "private-direct-query-planner")]
    #[tokio::test]
    async fn interrupted_private_cursor_traversal_resumes_after_the_retained_page() {
        struct Presenter;

        #[async_trait]
        impl DirectQueryPresenter for Presenter {
            async fn traverse(
                &self,
                execution: &mut healthmd_operations::service::QueryExecution<'_>,
                _: bool,
                _: &CancellationToken,
            ) -> Option<Value> {
                let initial = serde_json::to_vec(execution.pending_query().unwrap()).unwrap();
                let first = execution.read_page(&initial).await.unwrap();
                assert_eq!(first["next_cursor"], "retained");
                let mut crossed = execution.pending_query().unwrap().clone();
                crossed["page"]["cursor"] = json!("other");
                assert!(execution.read_page(&serde_json::to_vec(&crossed).unwrap()).await.is_none());
                None
            }

            async fn present(
                &self,
                _: &Value,
                _: bool,
                _: bool,
                _: &CancellationToken,
            ) -> Option<Value> {
                None
            }
        }

        let backend = ScriptedBackend::new([Ok(page(1, Some("retained"))), Ok(page(2, None))]);
        let application = Arc::new(
            HealthMdApplication::new(backend.clone(), SurfaceProfile::LocalReadOnly)
                .with_direct_query_presenter(Arc::new(Presenter)),
        );
        let reply = application
            .session(CallerIdentity::local_read_only())
            .call_tool(
                "healthmd_query",
                raw_query_arguments(true),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        let body: Value = serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["receipt"]["page_count"], 2);
        let requests = backend.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].query["page"]["cursor"], Value::Null);
        assert_eq!(requests[1].query["page"]["cursor"], "retained");
    }

    #[cfg(feature = "private-direct-query-planner")]
    #[tokio::test]
    async fn private_aggregate_uses_validated_pages_and_falls_back_without_refetching() {
        struct Presenter(bool);

        #[async_trait]
        impl DirectQueryPresenter for Presenter {
            async fn present(
                &self,
                _: &Value,
                _: bool,
                _: bool,
                _: &CancellationToken,
            ) -> Option<Value> {
                panic!("the aggregate candidate is offered the individual pages");
            }

            async fn present_complete_pages(
                &self,
                pages: &[Value],
                _: bool,
                _: &CancellationToken,
            ) -> Option<Value> {
                assert_eq!(pages, [page(1, Some("bound-cursor")), page(2, None)]);
                self.0.then(|| json!({"assembled_by": "candidate_fixture"}))
            }
        }

        for selected in [true, false] {
            let backend =
                ScriptedBackend::new([Ok(page(1, Some("bound-cursor"))), Ok(page(2, None))]);
            let application = Arc::new(
                HealthMdApplication::new(backend.clone(), SurfaceProfile::LocalReadOnly)
                    .with_direct_query_presenter(Arc::new(Presenter(selected))),
            );
            let reply = application
                .session(CallerIdentity::local_read_only())
                .call_tool(
                    "healthmd_query",
                    raw_query_arguments(true),
                    CancellationToken::new(),
                    None,
                )
                .await
                .unwrap();
            if selected {
                assert_eq!(reply, json!({"assembled_by": "candidate_fixture"}));
            } else {
                let body: Value =
                    serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
                assert_eq!(body["receipt"]["page_count"], 2);
                assert_eq!(body["receipt"]["item_count"], 3);
                assert_eq!(body["receipt"]["traversal_complete"], true);
            }
            let requests = backend.requests.lock().unwrap();
            assert_eq!(requests.len(), 2);
            assert_eq!(requests[1].query["page"]["cursor"], "bound-cursor");
        }
    }

    #[cfg(feature = "private-direct-query-planner")]
    #[tokio::test]
    async fn cancellation_during_private_presentation_discards_the_candidate() {
        struct Presenter(tokio::sync::Notify);

        #[async_trait]
        impl DirectQueryPresenter for Presenter {
            async fn present(
                &self,
                _: &Value,
                _: bool,
                _: bool,
                cancellation: &CancellationToken,
            ) -> Option<Value> {
                self.0.notify_one();
                cancellation.cancelled().await;
                Some(json!({"isError": false, "content": []}))
            }
        }

        let presenter = Arc::new(Presenter(tokio::sync::Notify::new()));
        let backend = ScriptedBackend::new([Ok(page(1, None))]);
        let application = Arc::new(
            HealthMdApplication::new(backend.clone(), SurfaceProfile::LocalReadOnly)
                .with_direct_query_presenter(presenter.clone()),
        );
        let session = application.session(CallerIdentity::local_read_only());
        let cancellation = CancellationToken::new();
        let call = session.call_tool(
            "healthmd_query",
            raw_query_arguments(false),
            cancellation.clone(),
            None,
        );
        let cancel = async {
            presenter.0.notified().await;
            cancellation.cancel();
        };
        let (reply, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(call, cancel)
        })
        .await
        .expect("private presentation cancellation completed");
        let reply = reply.unwrap();
        let value: Value = serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(reply["isError"], true);
        assert_eq!(value["error"], "healthmd_request_cancelled");
        assert_eq!(backend.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn blocked_query_observes_transport_cancellation() {
        struct BlockingBackend;

        #[async_trait]
        impl HealthDataBackend for BlockingBackend {
            fn capabilities(&self) -> BackendCapabilities {
                BackendCapabilities {
                    source_kind: "fixture".to_owned(),
                    transport: "fixture".to_owned(),
                    supports_queries: true,
                    supports_local_file_exports: false,
                    requires_foreground_source: false,
                    instructions: "Use the fixture.".to_owned(),
                }
            }

            async fn readiness(&self, _context: &CallContext) -> Result<Value, BackendError> {
                std::future::pending().await
            }

            async fn doctor(&self, _context: &CallContext) -> Result<Value, BackendError> {
                std::future::pending().await
            }

            async fn query_page(
                &self,
                _context: &CallContext,
                _request: QueryPageRequest,
            ) -> Result<Value, BackendError> {
                std::future::pending().await
            }
        }

        let application = Arc::new(HealthMdApplication::new(
            Arc::new(BlockingBackend),
            SurfaceProfile::RemoteReadOnly,
        ));
        let session = application.session(CallerIdentity::loopback());
        let cancellation = CancellationToken::new();
        let cancelling = cancellation.clone();
        let call = session.call_tool(
            "healthmd_query",
            raw_query_arguments(false),
            cancellation,
            None,
        );
        let cancel = async move {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            cancelling.cancel();
        };
        let (result, ()) = tokio::join!(call, cancel);
        let result = result.unwrap();
        let text: Value = serde_json::from_str(
            result
                .pointer("/content/0/text")
                .and_then(Value::as_str)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(text["error"], "healthmd_request_cancelled");
        assert_eq!(text["operation_outcome"], "cancelled");
        assert_eq!(result["isError"], true);
    }

    #[test]
    fn mcp_app_negotiation_is_session_scoped() {
        let backend = ScriptedBackend::new([]);
        let application = Arc::new(HealthMdApplication::new(
            backend,
            SurfaceProfile::RemoteReadOnly,
        ));
        let ui = application.session(CallerIdentity::loopback());
        let text = application.session(CallerIdentity::loopback());
        ui.set_ui_enabled(true);

        assert_eq!(ui.list_resources().len(), 1);
        assert!(text.list_resources().is_empty());
        assert!(ui.list_tools().iter().any(|tool| {
            tool.pointer("/_meta/ui/resourceUri") == Some(&json!(apps::RESOURCE_URI))
        }));
        assert!(
            ui.list_tools()
                .iter()
                .filter(|tool| {
                    tool["name"]
                        .as_str()
                        .is_some_and(|name| name.starts_with("healthmd_pairing_"))
                })
                .all(|tool| tool.pointer("/_meta/ui").is_none())
        );
        assert!(
            text.list_tools()
                .iter()
                .all(|tool| tool.pointer("/_meta/ui").is_none())
        );
    }

    #[tokio::test]
    async fn read_only_stdio_exposes_only_read_tools_and_capabilities() {
        let backend = ScriptedBackend::new([]);
        let application = Arc::new(HealthMdApplication::new(
            backend,
            SurfaceProfile::LocalReadOnly,
        ));
        let caller = CallerIdentity::local_read_only();
        assert_eq!(caller.mode, CallerMode::LocalStdio);
        assert!(caller.has_scope("healthmd:read"));
        assert!(!caller.has_scope("healthmd:pair"));
        assert!(!caller.has_scope("healthmd:export"));

        let session = application.session(caller);
        session.set_ui_enabled(true);
        let tools = session.list_tools();
        assert_eq!(tools.len(), 13);
        assert!(tools.iter().all(|tool| {
            tool.pointer("/annotations/readOnlyHint") == Some(&json!(true))
                && !tool["name"].as_str().is_some_and(|name| {
                    name.starts_with("healthmd_pairing_")
                        || name.starts_with("healthmd_export_")
                        || name == "healthmd_raw_artifact_read"
                })
        }));
        assert_eq!(session.list_resources().len(), 1);
        assert!(session.read_resource(apps::PAIRING_RESOURCE_URI).is_err());
        assert!(!session.instructions().contains("healthmd_pairing_start"));
        assert!(session.instructions().contains("healthmd direct pair"));
        assert!(session.instructions().contains("no Health.md cloud"));

        let capabilities = session
            .call_tool(
                "healthmd_capabilities",
                json!({}),
                CancellationToken::new(),
                None,
            )
            .await
            .unwrap();
        let capabilities: Value =
            serde_json::from_str(capabilities["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(capabilities["surface_profile"], "local_read_only");
        assert_eq!(capabilities["supports_local_pairing"], false);
        assert_eq!(capabilities["supports_local_file_exports"], false);
        assert_eq!(
            capabilities["operations"].as_array().map(Vec::len),
            Some(13)
        );

        for (name, arguments) in local_tool_calls() {
            let error = session
                .call_tool(name, arguments, CancellationToken::new(), None)
                .await
                .unwrap_err();
            assert_eq!(error.code, -32_602);
            assert_eq!(error.message, "Unknown tool");
        }
    }

    #[test]
    fn remote_read_only_instructions_are_operator_scoped() {
        let application = Arc::new(HealthMdApplication::new(
            ScriptedBackend::new([]),
            SurfaceProfile::RemoteReadOnly,
        ));
        let session = application.session(CallerIdentity::loopback());
        let instructions = session.instructions();
        assert!(instructions.contains("server operator"));
        assert!(instructions.contains("no synchronized health-data corpus"));
        assert!(!instructions.contains("healthmd direct pair"));
        assert!(!instructions.contains("healthmd_pairing_start"));
        assert!(!instructions.contains("no Health.md cloud"));
    }

    #[tokio::test]
    async fn remote_profile_rejects_every_local_tool_before_backend_dispatch() {
        let backend = ScriptedBackend::new([]);
        let application = Arc::new(HealthMdApplication::new(
            backend,
            SurfaceProfile::RemoteReadOnly,
        ));
        let session = application.session(CallerIdentity::loopback());
        for (name, arguments) in local_tool_calls() {
            let error = session
                .call_tool(name, arguments, CancellationToken::new(), None)
                .await
                .unwrap_err();
            assert_eq!(error.code, -32_602);
            assert_eq!(error.message, "Unknown tool");
        }
    }
}
