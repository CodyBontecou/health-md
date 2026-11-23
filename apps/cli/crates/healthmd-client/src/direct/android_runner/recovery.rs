use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use tokio::time::{Instant, timeout_at};

use super::{PrivateAndroidRunner, read_frame, write_frame};
use crate::{ClientError, direct::DirectRecoveryAction, job::JobState};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecoveryPlan {
    action: DirectRecoveryAction,
}

impl PrivateAndroidRunner {
    pub(in crate::direct) async fn plan_recovery(
        &self,
        state: JobState,
    ) -> Result<DirectRecoveryAction, ClientError> {
        let deadline = Instant::now() + Duration::from_secs(30);
        timeout_at(deadline, async {
            let mut io = self.start(deadline).await?;
            write_frame(&mut io.input, json!({"version":1,"recoveryState":state})).await?;
            #[cfg(test)]
            if let Ok((sent, release)) =
                crate::direct::SYNTHETIC_RECOVERY_PLAN.try_with(Clone::clone)
            {
                sent.notify_one();
                release.notified().await;
            }
            let plan: RecoveryPlan = read_frame(&mut io.output).await?;
            io.finish().await?;
            if plan.action != DirectRecoveryAction::for_state(state) {
                return Err(ClientError::UnexpectedMessage);
            }
            Ok(plan.action)
        })
        .await
        .map_err(|_| ClientError::TimedOut)?
    }
}
