use std::io::{self, Read};

use sha2::{Digest as _, Sha256, digest::Output};
use tokio::time::Instant;
use tokio_util::sync::{CancellationToken, DropGuard};

use super::until_preview_deadline;
use crate::ClientError;

pub(super) const VERIFY_CHUNK_BYTES: usize = 64 * 1024;

pub(super) struct VerificationBudget {
    deadline: Option<Instant>,
    cancellation: CancellationToken,
}

impl VerificationBudget {
    #[cfg(any(unix, all(windows, target_arch = "x86_64"), test))]
    pub(super) fn unlimited() -> Self {
        Self {
            deadline: None,
            cancellation: CancellationToken::new(),
        }
    }

    /// Blocking verification keeps checking after the asynchronous caller leaves.
    /// Dropping its guard stops the next chunk without cancelling the caller's token.
    pub(super) fn start(deadline: Instant, parent: &CancellationToken) -> (Self, DropGuard) {
        let cancellation = parent.child_token();
        let guard = cancellation.clone().drop_guard();
        (
            Self {
                deadline: Some(deadline),
                cancellation,
            },
            guard,
        )
    }

    pub(super) fn check(&self) -> Result<(), ClientError> {
        if self.cancellation.is_cancelled() {
            return Err(ClientError::WaitCancelled);
        }
        if self
            .deadline
            .is_some_and(|deadline| Instant::now() >= deadline)
        {
            return Err(ClientError::TimedOut);
        }
        Ok(())
    }
}

/// Waiting is bounded even if an OS read has not returned. The blocking worker
/// checks the same budget before starting and after each admitted read or traversal.
pub(super) async fn verify_blocking<T: Send + 'static>(
    deadline: Instant,
    cancellation: &CancellationToken,
    verify: impl FnOnce(&VerificationBudget) -> Result<T, ClientError> + Send + 'static,
) -> Result<T, ClientError> {
    let (budget, _cancel_on_drop) = VerificationBudget::start(deadline, cancellation);
    until_preview_deadline(deadline, cancellation, async move {
        tokio::task::spawn_blocking(move || {
            budget.check()?;
            let result = verify(&budget)?;
            budget.check()?;
            Ok(result)
        })
        .await
        .map_err(|_| ClientError::UnexpectedMessage)?
    })
    .await
}

pub(super) fn digest_reader(
    mut input: impl Read,
    budget: &VerificationBudget,
) -> Result<(u64, Output<Sha256>), ClientError> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; VERIFY_CHUNK_BYTES];
    let mut length = 0;
    loop {
        budget.check()?;
        match input.read(&mut buffer) {
            Ok(0) => {
                budget.check()?;
                return Ok((length, hasher.finalize()));
            }
            Ok(count) => {
                hasher.update(&buffer[..count]);
                length += count as u64;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return Err(ClientError::UnexpectedMessage),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn dropped_caller_interrupts_between_chunks_without_cancelling_parent() {
        struct StopsAfterRead(Option<DropGuard>);
        impl Read for StopsAfterRead {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                drop(self.0.take().expect("must stop before a second read"));
                assert_eq!(buffer.len(), VERIFY_CHUNK_BYTES);
                Ok(buffer.len())
            }
        }

        let parent = CancellationToken::new();
        let (budget, on_drop) =
            VerificationBudget::start(Instant::now() + Duration::from_secs(10), &parent);
        assert!(matches!(
            digest_reader(StopsAfterRead(Some(on_drop)), &budget),
            Err(ClientError::WaitCancelled)
        ));
        assert!(!parent.is_cancelled());
    }

    #[test]
    fn expired_or_cancelled_before_admission_reads_nothing() {
        struct Unreadable;
        impl Read for Unreadable {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                panic!("expired or cancelled verification must not read");
            }
        }

        let parent = CancellationToken::new();
        let (budget, _on_drop) = VerificationBudget::start(Instant::now(), &parent);
        assert!(matches!(
            digest_reader(Unreadable, &budget),
            Err(ClientError::TimedOut)
        ));
        parent.cancel();
        assert!(matches!(
            digest_reader(Unreadable, &budget),
            Err(ClientError::WaitCancelled)
        ));
    }

    #[tokio::test]
    async fn dropping_async_waiter_stops_the_worker_at_its_next_checkpoint() {
        let parent = CancellationToken::new();
        let caller = parent.clone();
        let (started, wait_started) = tokio::sync::oneshot::channel();
        let (release, wait_release) = std::sync::mpsc::channel();
        let (finished, wait_finished) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            verify_blocking(
                Instant::now() + Duration::from_secs(10),
                &caller,
                move |budget| {
                    started.send(()).unwrap();
                    wait_release.recv_timeout(Duration::from_secs(5)).unwrap();
                    let result = budget.check();
                    finished
                        .send(matches!(result, Err(ClientError::WaitCancelled)))
                        .unwrap();
                    result
                },
            )
            .await
        });
        wait_started.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        release.send(()).unwrap();
        assert!(wait_finished.await.unwrap());
        assert!(!parent.is_cancelled());
    }

    #[test]
    fn complete_input_keeps_the_exact_digest_across_chunk_boundaries() {
        let bytes = vec![0x42; VERIFY_CHUNK_BYTES * 2 + 7];
        let (length, hash) = digest_reader(&bytes[..], &VerificationBudget::unlimited()).unwrap();
        assert_eq!(length, bytes.len() as u64);
        assert_eq!(hash, Sha256::digest(&bytes));
    }
}
