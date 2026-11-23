use std::time::Duration;

use healthmd_protocol::wire::PeerPlatform;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::{Instant, sleep_until, timeout_at};
use tokio_util::sync::CancellationToken;

use super::{PrivateAndroidRunner, RunnerIo, read_frame, write_frame};
use crate::{
    ClientError,
    credentials::CredentialStore,
    direct::{PairedWakeListener, WakeProgress, WakeReadiness, WakeWindow, wake_progress_message},
};

const STARTUP_LIMIT: Duration = Duration::from_secs(30);
const CHILD_EXIT_LIMIT: Duration = Duration::from_secs(2);

#[derive(Deserialize)]
#[serde(untagged)]
enum Frame {
    Call(Call),
    Finished(Finished),
}

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Call {
    Clock,
    Cancelled,
    Readiness {
        timeout_millis: u64,
    },
    RequestWake,
    WaitUntil {
        millis: u64,
    },
    Progress {
        elapsed_seconds: u64,
        timeout_seconds: u64,
        message: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Finished {
    outcome: Outcome,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Ready,
    TimedOut,
}

enum Completion {
    Ready(RunnerIo),
    TimedOut(RunnerIo),
}

impl Completion {
    async fn finish(self) -> Result<(), ClientError> {
        let finish = async {
            match self {
                Self::Ready(mut io) => {
                    write_frame(&mut io.input, json!({"value":"ready"})).await?;
                    if !matches!(
                        read_frame(&mut io.output).await?,
                        Frame::Finished(Finished {
                            outcome: Outcome::Ready
                        })
                    ) {
                        return Err(ClientError::UnexpectedMessage);
                    }
                    io.finish().await
                }
                Self::TimedOut(io) => {
                    io.finish().await?;
                    Err(ClientError::TimedOut)
                }
            }
        };
        timeout_at(Instant::now() + CHILD_EXIT_LIMIT, finish)
            .await
            .map_err(|_| ClientError::TimedOut)?
    }
}

enum WakeReply {
    Ready,
    Value(Value),
}

impl PrivateAndroidRunner {
    pub(in crate::direct) async fn drive_wake<C: CredentialStore>(
        &self,
        listener: PairedWakeListener<'_, C>,
        window: WakeWindow,
        request_wake: bool,
        cancellation: &CancellationToken,
        on_progress: impl FnMut(WakeProgress),
    ) -> Result<(), ClientError> {
        let run = async {
            let startup_deadline = Instant::now() + STARTUP_LIMIT;
            let mut io = timeout_at(startup_deadline, self.start(startup_deadline))
                .await
                .map_err(|_| ClientError::TimedOut)??;
            let platform = match listener.platform {
                Some(PeerPlatform::Ios) => "ios",
                Some(PeerPlatform::Android) => "android",
                _ => "unknown",
            };
            let started = timeout_at(startup_deadline, async {
                write_frame(
                    &mut io.input,
                    json!({"version":1,"wake":{
                        "platform": platform,
                        "timeoutSeconds": window.timeout_seconds(),
                        "requestWake": request_wake,
                    }}),
                )
                .await?;
                if !matches!(read_frame(&mut io.output).await?, Frame::Call(Call::Clock)) {
                    return Err(ClientError::UnexpectedMessage);
                }
                Ok(Instant::now())
            })
            .await
            .map_err(|_| ClientError::TimedOut)??;
            let deadline = started + window.timeout();
            let bridge = WakeBridge {
                listener,
                window,
                started,
                deadline,
                cancellation,
                on_progress,
                can_request_wake: request_wake && platform != "android",
                notification_attempted: false,
                retry: false,
            };
            timeout_at(deadline + CHILD_EXIT_LIMIT, bridge.run(io))
                .await
                .map_err(|_| ClientError::TimedOut)?
        };
        let completion = tokio::select! {
            biased;
            () = cancellation.cancelled() => Err(ClientError::WaitCancelled),
            result = run => result,
        }?;
        // Readiness is already a native fact. Drop the listener before asking the
        // child to acknowledge it and do not let late cancellation overturn it.
        completion.finish().await
    }
}

struct WakeBridge<'a, C, Progress> {
    listener: PairedWakeListener<'a, C>,
    window: WakeWindow,
    started: Instant,
    deadline: Instant,
    cancellation: &'a CancellationToken,
    on_progress: Progress,
    can_request_wake: bool,
    notification_attempted: bool,
    retry: bool,
}

impl<C: CredentialStore, Progress: FnMut(WakeProgress)> WakeBridge<'_, C, Progress> {
    async fn run(mut self, mut io: RunnerIo) -> Result<Completion, ClientError> {
        write_frame(&mut io.input, json!({"value":0})).await?;
        loop {
            match read_frame(&mut io.output).await? {
                Frame::Call(call) => match self.call(call).await? {
                    WakeReply::Ready => return Ok(Completion::Ready(io)),
                    WakeReply::Value(value) => {
                        write_frame(&mut io.input, json!({"value":value})).await?
                    }
                },
                Frame::Finished(Finished {
                    outcome: Outcome::TimedOut,
                }) if Instant::now() >= self.deadline => return Ok(Completion::TimedOut(io)),
                _ => return Err(ClientError::UnexpectedMessage),
            }
        }
    }

    async fn call(&mut self, call: Call) -> Result<WakeReply, ClientError> {
        let value = match call {
            Call::Clock => json!(self.started.elapsed().as_millis()),
            Call::Cancelled => json!(self.cancellation.is_cancelled()),
            Call::Readiness { timeout_millis } if (1..=2000).contains(&timeout_millis) => {
                if Instant::now() >= self.deadline {
                    return Err(ClientError::TimedOut);
                }
                let readiness = self
                    .listener
                    .readiness(
                        Duration::from_millis(timeout_millis),
                        self.deadline,
                        self.cancellation,
                    )
                    .await?;
                self.retry = true;
                json!(match readiness {
                    WakeReadiness::Active => return Ok(WakeReply::Ready),
                    WakeReadiness::Inactive => "inactive",
                    WakeReadiness::Unreachable => "unreachable",
                    WakeReadiness::AttemptTimedOut => "attempt_timed_out",
                })
            }
            Call::RequestWake if self.can_request_wake && self.retry => {
                self.can_request_wake = false;
                if Instant::now() >= self.deadline {
                    return Err(ClientError::TimedOut);
                }
                self.notification_attempted = self
                    .listener
                    .request_enrolled_wake(self.deadline, self.cancellation)
                    .await?;
                json!(if self.notification_attempted {
                    "attempted"
                } else {
                    "skipped"
                })
            }
            Call::WaitUntil { millis }
                if self.retry && millis <= self.window.timeout_seconds() * 1000 =>
            {
                sleep_until(self.started + Duration::from_millis(millis)).await;
                json!("elapsed")
            }
            Call::Progress {
                elapsed_seconds,
                timeout_seconds,
                message,
            } if self.retry
                && timeout_seconds == self.window.timeout_seconds()
                && elapsed_seconds <= self.started.elapsed().as_secs() =>
            {
                let expected =
                    wake_progress_message(self.listener.platform, self.notification_attempted);
                if message != expected {
                    return Err(ClientError::UnexpectedMessage);
                }
                (self.on_progress)(WakeProgress {
                    elapsed_seconds,
                    timeout_seconds,
                    message: expected,
                });
                Value::Null
            }
            _ => return Err(ClientError::UnexpectedMessage),
        };
        Ok(WakeReply::Value(value))
    }
}
