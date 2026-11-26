use super::v1_job_admission::{Admission, JobAdmission};
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use serde_json::json;

tokio::task_local! {
    pub(super) static JOB_ADMISSION_SHADOW: ControlShadow;
}

pub(super) async fn compare(input: JobAdmission, admission: Admission) {
    let Ok(runner) = JOB_ADMISSION_SHADOW.try_with(|shadow| shadow.runner.clone()) else {
        return;
    };
    let verdict = if runner.is_some() {
        let frame = json!({"version":1,"role":"direct_v1_job_admission_compare","input":input});
        replay_with(runner, vec![frame], json!(admission)).await
    } else {
        Verdict::Unavailable
    };
    JOB_ADMISSION_SHADOW.with(|shadow| shadow.verdicts.borrow_mut().push(verdict));
}
