use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_mcp::application::DirectQueryPlanner;
use healthmd_operations::{QueryDetailLevel, QueryInvocation};
use healthmd_protocol::transfer::sha256_hex;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Semaphore, mpsc};
use tokio_util::sync::CancellationToken;

use crate::mcp_export_shadow::ExportResultInstallation;

const MAX_BYTES: usize = 2 * 1024 * 1024;

/// Compile-time pin for one equivalent native query plan.
pub struct FrozenQueryPlan {
    pub operation: &'static str,
    pub arguments_sha256: &'static str,
    pub invocation_sha256: &'static str,
}

pub struct FrozenQueryPlanner {
    installation: ExportResultInstallation,
    witnesses: &'static [FrozenQueryPlan],
    report: mpsc::Sender<bool>,
    active_plan: Semaphore,
}

impl FrozenQueryPlanner {
    pub fn new(
        installation: ExportResultInstallation,
        witnesses: &'static [FrozenQueryPlan],
        report: mpsc::Sender<bool>,
    ) -> Self {
        Self {
            installation,
            witnesses,
            report,
            active_plan: Semaphore::new(1),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    query: Value,
    detail_level: String,
    all_pages: bool,
}

#[async_trait::async_trait]
impl DirectQueryPlanner for FrozenQueryPlanner {
    async fn plan(
        &self,
        tool: &str,
        arguments: &Value,
        cancellation: &CancellationToken,
    ) -> Option<QueryInvocation> {
        if cancellation.is_cancelled() || !self.witnesses.iter().any(|pin| pin.operation == tool) {
            return None;
        }
        let bytes = serde_json::to_vec(arguments).ok()?;
        if bytes.len() > MAX_BYTES {
            return None;
        }
        let digest = sha256_hex(&bytes);
        let witness = self
            .witnesses
            .iter()
            .find(|pin| pin.operation == tool && pin.arguments_sha256 == digest)?;
        let Ok(_permit) = self.active_plan.try_acquire() else {
            let _ = self.report.try_send(false);
            return None;
        };
        let result = crate::mcp_export_shadow::replay(&self.installation, json!({
            "version":1,"role":"mcp_query_plan_replay","operation":tool,"arguments":STANDARD.encode(bytes),
        }), cancellation).await.ok().and_then(|reply| verify(reply, witness.invocation_sha256));
        if cancellation.is_cancelled() {
            return None;
        }
        let _ = self.report.try_send(result.is_some());
        result
    }
}

fn verify(reply: Value, pin: &str) -> Option<QueryInvocation> {
    let reply = reply.as_object().filter(|object| object.len() == 1)?;
    let encoded = reply.get("plan")?.as_str()?.as_bytes();
    if encoded.len() > 4 * MAX_BYTES.div_ceil(3) {
        return None;
    }
    let plan = STANDARD.decode(encoded).ok()?;
    if plan.len() > MAX_BYTES || sha256_hex(&plan) != pin {
        return None;
    }
    let plan: Plan = serde_json::from_slice(&plan).ok()?;
    let detail_level = match plan.detail_level.as_str() {
        "summary" => QueryDetailLevel::Summary,
        "lossless" => QueryDetailLevel::Lossless,
        _ => return None,
    };
    plan.query.as_object()?;
    Some(QueryInvocation {
        query: plan.query,
        detail_level,
        all_pages: plan.all_pages,
    })
}
