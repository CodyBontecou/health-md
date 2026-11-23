use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use tokio::time::{Instant, timeout_at};

use super::{PrivateAndroidRunner, read_frame, write_frame};
use crate::{ClientError, direct::AndroidRecoveryAction, job::JobState};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecoveryPlan {
    action: AndroidRecoveryAction,
}

impl PrivateAndroidRunner {
    pub(in crate::direct) async fn plan_recovery(
        &self,
        state: JobState,
    ) -> Result<AndroidRecoveryAction, ClientError> {
        let deadline = Instant::now() + Duration::from_secs(30);
        timeout_at(deadline, async {
            let mut io = self.start(deadline).await?;
            write_frame(&mut io.input, json!({"version":1,"recoveryState":state})).await?;
            let plan: RecoveryPlan = read_frame(&mut io.output).await?;
            io.finish().await?;
            if plan.action != AndroidRecoveryAction::for_state(state) {
                return Err(ClientError::UnexpectedMessage);
            }
            Ok(plan.action)
        })
        .await
        .map_err(|_| ClientError::TimedOut)?
    }
}
