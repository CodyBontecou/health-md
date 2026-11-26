use super::{ClientError, DirectRecoveryAction, JobState, SwiftUuid, Uuid};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
    any(test, all(unix, feature = "private-android-typescript")),
    derive(serde::Serialize),
    serde(rename_all = "snake_case")
)]
pub(super) enum Operation {
    Resume,
    Cancel,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[cfg_attr(
    any(test, all(unix, feature = "private-android-typescript")),
    derive(serde::Serialize),
    serde(tag = "action", rename_all = "snake_case")
)]
pub(super) enum Admission {
    Proceed {
        #[cfg_attr(
            any(test, all(unix, feature = "private-android-typescript")),
            serde(rename = "deviceID")
        )]
        device_id: Option<SwiftUuid>,
    },
    AlreadyCancelled,
    NotResumable,
    Unbound,
    WrongDevice {
        #[cfg_attr(
            any(test, all(unix, feature = "private-android-typescript")),
            serde(skip)
        )]
        requested: SwiftUuid,
    },
}

#[derive(Clone, Copy)]
#[cfg_attr(
    any(test, all(unix, feature = "private-android-typescript")),
    derive(serde::Serialize),
    serde(rename_all = "camelCase")
)]
pub(super) struct JobAdmission {
    pub operation: Operation,
    pub state: JobState,
    pub cancellation_requested: bool,
    pub pinned_device: Option<SwiftUuid>,
    pub requested_device: Option<SwiftUuid>,
}

impl JobAdmission {
    pub fn plan(self) -> Admission {
        match self.operation {
            Operation::Resume => {
                if self.cancellation_requested
                    || DirectRecoveryAction::for_state(self.state) == DirectRecoveryAction::Blocked
                {
                    return Admission::NotResumable;
                }
            }
            Operation::Cancel => {
                if self.state == JobState::Cancelled {
                    return Admission::AlreadyCancelled;
                }
                if self.state.is_terminal() {
                    return Admission::NotResumable;
                }
                if self.pinned_device.is_none() {
                    return Admission::Unbound;
                }
            }
        }
        if let Some(requested) = self
            .requested_device
            .filter(|&id| Some(id) != self.pinned_device)
        {
            return Admission::WrongDevice { requested };
        }
        Admission::Proceed {
            device_id: self.pinned_device,
        }
    }

    pub fn apply(self, job_id: Uuid, admission: Admission) -> Result<Option<Uuid>, ClientError> {
        match admission {
            Admission::Proceed { device_id } => Ok(device_id.map(|device| device.0)),
            Admission::AlreadyCancelled => Ok(None),
            Admission::NotResumable => Err(ClientError::JobNotResumable(
                job_id,
                format!("{:?}", self.state).to_lowercase(),
            )),
            Admission::Unbound => Err(ClientError::JobNotResumable(job_id, "unbound".into())),
            Admission::WrongDevice { requested } => Err(ClientError::DeviceNotPaired(requested.0)),
        }
    }
}

#[cfg(test)]
#[test]
fn synthetic_direct_v1_job_admission_oracle() {
    use serde_json::json;

    let pinned = SwiftUuid(Uuid::from_u128(1));
    let crossed = SwiftUuid(Uuid::from_u128(2));
    let mut cases = Vec::new();
    for state in [
        JobState::Queued,
        JobState::Connecting,
        JobState::Sent,
        JobState::Accepted,
        JobState::Preparing,
        JobState::Transferring,
        JobState::Paused,
        JobState::AwaitingPeerAcknowledgement,
        JobState::CancellationPending,
        JobState::Completed,
        JobState::Failed,
        JobState::Cancelled,
    ] {
        for operation in [Operation::Resume, Operation::Cancel] {
            for cancellation_requested in [false, true] {
                for pinned_device in [None, Some(pinned)] {
                    for (selector, requested_device) in [
                        ("default", None),
                        ("matching", Some(pinned)),
                        ("crossed", Some(crossed)),
                    ] {
                        let input = JobAdmission {
                            operation,
                            state,
                            cancellation_requested,
                            pinned_device,
                            requested_device,
                        };
                        cases.push(json!({
                            "name": format!("{operation:?}/{state:?}/{cancellation_requested}/{}/{selector}", pinned_device.is_some()),
                            "input": input,
                            "expected": input.plan(),
                        }));
                    }
                }
            }
        }
    }
    assert_eq!(cases.len(), 288);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_JOB_ADMISSION_ORACLE") {
        std::fs::write(path, serde_json::to_vec_pretty(&cases).unwrap()).unwrap();
    }
}
