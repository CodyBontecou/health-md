use std::time::Duration;

use healthmd_protocol::v2;
use tokio::time::{Instant, timeout};
use uuid::Uuid;

use super::{
    AndroidControlFrontier, record_android_acceptance, record_android_progress,
    record_android_rejection_observing,
};
use crate::{
    ClientError,
    job::JobState,
    secure_channel::{SecureChannel, V2SecurePayload},
    storage::StorageLayout,
    v2_job::V2JobStore,
    v2_receiver::{V2ArtifactReceipt, V2ArtifactReceiver},
};

pub(super) const CANCELLATION_POLL_INTERVAL: Duration = Duration::from_millis(250);

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum SyntheticAckDrop {
    Partition,
    Final,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static SYNTHETIC_ACK_DROP: (Uuid, SyntheticAckDrop);
}

#[cfg(test)]
fn drop_synthetic_ack(job_id: Uuid, phase: SyntheticAckDrop) -> Result<(), ClientError> {
    if SYNTHETIC_ACK_DROP
        .try_with(|drop| *drop == (job_id, phase))
        .unwrap_or(false)
    {
        return Err(ClientError::Connection(
            "synthetic acknowledgment drop".into(),
        ));
    }
    Ok(())
}

pub(crate) enum AndroidTransferAction {
    Continue,
    Reply(v2::Message),
    Finished(Result<V2ArtifactReceipt, ClientError>),
}

pub(crate) struct AndroidTransferReceiver<'a> {
    request: &'a v2::ExportRequest,
    jobs: &'a V2JobStore,
    destination: Uuid,
    receiver: V2ArtifactReceiver,
    accepted: Option<v2::ExportAccepted>,
    cancellation_sent: bool,
    final_acknowledged: bool,
}

impl<'a> AndroidTransferReceiver<'a> {
    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn generated_destination(&self) -> bool {
        self.request.product.product_id() == v2::ProductId::GeneratedFilesV1
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn destination_admission_facts(
        &self,
        manifest_id: Option<Uuid>,
    ) -> Result<serde_json::Value, ClientError> {
        self.receiver.destination_admission_facts(manifest_id)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn terminal_record(&self) -> Result<crate::v2_job::V2JobRecord, ClientError> {
        self.jobs.load(self.request.job_id)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn generated_path_page(
        &self,
        offset: usize,
    ) -> Result<Vec<(Uuid, &str)>, ClientError> {
        self.receiver.generated_path_page(offset)
    }

    pub(crate) fn new(
        layout: StorageLayout,
        jobs: &'a V2JobStore,
        request: &'a v2::ExportRequest,
        destination: Uuid,
        deadline: Instant,
        scoped_daily_note_version: Option<i32>,
    ) -> Result<Self, ClientError> {
        let mut receiver = V2ArtifactReceiver::new(layout, jobs.clone());
        if request.product.product_id() == v2::ProductId::GeneratedFilesV1 {
            receiver.configure_scoped_daily_notes(scoped_daily_note_version)?;
        }
        receiver.set_deadline(deadline.into_std());
        Ok(Self {
            request,
            jobs,
            destination,
            receiver,
            accepted: None,
            cancellation_sent: false,
            final_acknowledged: jobs.load(request.job_id)?.state
                == JobState::AwaitingPeerAcknowledgement,
        })
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    pub(super) fn raw_snapshot_after_confirmation(
        &self,
        receipt: &V2ArtifactReceipt,
    ) -> Option<(
        crate::v2_receiver::RawSnapshotBinding,
        crate::v2_receiver::RawSnapshotCopySource,
    )> {
        self.receiver.raw_snapshot_after_confirmation(receipt)
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    pub(super) fn raw_snapshot_before_publication(
        &self,
        finalize: &v2::TransferFinalize,
        filename: &str,
        matches_manifest: impl FnOnce(&v2::ArtifactManifest) -> bool,
    ) -> Option<(
        crate::v2_receiver::RawSnapshotBinding,
        crate::v2_receiver::RawSnapshotCopySource,
    )> {
        if !self.can_compare_before_publication() {
            return None;
        }
        self.receiver
            .raw_snapshot_before_publication(finalize, filename, matches_manifest)
    }

    #[cfg(all(
        windows,
        target_arch = "x86_64",
        any(test, feature = "private-android-typescript")
    ))]
    pub(super) fn windows_raw_snapshot_before_publication(
        &self,
        finalize: &v2::TransferFinalize,
        filename: &str,
        matches_manifest: impl FnOnce(&v2::ArtifactManifest) -> bool,
    ) -> Option<(
        std::path::PathBuf,
        Vec<crate::v2_receiver::RawSnapshotSegment>,
    )> {
        if !self.can_compare_before_publication() {
            return None;
        }
        self.receiver
            .windows_raw_snapshot_before_publication(finalize, filename, matches_manifest)
    }

    #[cfg(all(
        any(unix, all(windows, target_arch = "x86_64")),
        any(test, feature = "private-android-typescript")
    ))]
    fn can_compare_before_publication(&self) -> bool {
        !self.final_acknowledged && !self.cancellation_sent && self.pending_cancellation().is_none()
    }

    #[cfg(all(
        any(unix, all(windows, target_arch = "x86_64")),
        any(test, feature = "private-android-typescript")
    ))]
    pub(super) async fn wait_for_cancellation(&self) {
        while self.pending_cancellation().is_none() {
            tokio::time::sleep(CANCELLATION_POLL_INTERVAL).await;
        }
    }

    pub(crate) fn pending_cancellation(&self) -> Option<v2::Message> {
        (!self.cancellation_sent && self.jobs.cancellation_requested(self.request.job_id))
            .then_some(v2::Message::Cancel(v2::JobPayload {
                job_id: self.request.job_id,
            }))
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) const fn awaiting_peer_confirmation(&self) -> bool {
        self.final_acknowledged
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn finalization_inventory_page(
        &self,
        offset: usize,
    ) -> Result<serde_json::Value, ClientError> {
        self.receiver.finalization_inventory_page(offset)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn published_finalization(&self) -> Result<serde_json::Value, ClientError> {
        self.receiver.published_finalization(self.request.job_id)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn manifest_admission_facts(
        &self,
        manifest: &v2::ArtifactManifest,
    ) -> Result<serde_json::Value, ClientError> {
        self.receiver.manifest_admission_facts(manifest)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn session_admission_facts(
        &self,
        session: &v2::TransferSession,
    ) -> Result<serde_json::Value, ClientError> {
        let accepted = self
            .accepted
            .as_ref()
            .ok_or(ClientError::UnexpectedMessage)?;
        self.receiver
            .session_admission_facts(self.request, accepted, session)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn export_acceptance_facts(
        &self,
        accepted: &v2::ExportAccepted,
    ) -> serde_json::Value {
        use chrono::Datelike as _;

        let range = &accepted.resolved_range;
        let (start, end) = super::parse_android_acceptance_dates(range);
        serde_json::json!({
            "destination": self.destination,
            "startDay": start.map(|date| date.num_days_from_ce()),
            "endDay": end.map(|date| date.num_days_from_ce()),
            "zoneKnown": range.time_zone_id.parse::<chrono_tz::Tz>().is_ok(),
            "acceptedAtNanos": accepted.accepted_at.timestamp_subsec_nanos(),
        })
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn prepare_for_runner(
        &mut self,
        open: v2::TransferOpen,
    ) -> Result<(v2::TransferDisposition, serde_json::Value), ClientError> {
        self.receiver.disposition_for_runner(open)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn commit_for_runner(
        &mut self,
        complete: &v2::TransferPartitionComplete,
    ) -> Result<(v2::TransferPartitionAcknowledgement, serde_json::Value), ClientError> {
        self.commit(complete, V2ArtifactReceiver::commit_partition_for_runner)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn finalize_for_runner(
        &mut self,
        finalize: &v2::TransferFinalize,
    ) -> Result<(v2::TransferFinalAcknowledgement, Option<serde_json::Value>), ClientError> {
        self.finalize(finalize, V2ArtifactReceiver::finalize_for_runner)
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) async fn finalize_with_generated_comparison(
        &mut self,
        finalize: &v2::TransferFinalize,
        mode: crate::v2_receiver::GeneratedComparisonMode,
        comparison: &mut impl crate::v2_receiver::GeneratedCommitComparison,
    ) -> Result<(v2::TransferFinalAcknowledgement, Option<serde_json::Value>), ClientError> {
        let result = self
            .receiver
            .finalize_with_generated_comparison(finalize, mode, comparison)
            .await?;
        self.note_final_acknowledgement()?;
        Ok(result)
    }

    #[cfg(all(unix, any(test, feature = "private-android-typescript")))]
    pub(super) fn has_scoped_note_manifest(&self) -> bool {
        self.receiver.has_scoped_note_manifest()
    }

    fn finalize<T>(
        &mut self,
        finalize: &v2::TransferFinalize,
        publish: impl FnOnce(&mut V2ArtifactReceiver, &v2::TransferFinalize) -> Result<T, ClientError>,
    ) -> Result<T, ClientError> {
        let result = publish(&mut self.receiver, finalize)?;
        self.note_final_acknowledgement()?;
        Ok(result)
    }

    fn note_final_acknowledgement(&mut self) -> Result<(), ClientError> {
        self.final_acknowledged = true;
        #[cfg(test)]
        drop_synthetic_ack(self.request.job_id, SyntheticAckDrop::Final)?;
        Ok(())
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(super) fn append_for_runner(
        &mut self,
        frame: &[u8],
    ) -> Result<(v2::TransferChunkAcknowledgement, serde_json::Value), ClientError> {
        self.append(frame, V2ArtifactReceiver::append_for_runner)
    }

    fn append<T>(
        &mut self,
        frame: &[u8],
        persist: impl FnOnce(&mut V2ArtifactReceiver, &[u8]) -> Result<T, ClientError>,
    ) -> Result<T, ClientError> {
        if self.final_acknowledged {
            return Err(ClientError::UnexpectedMessage);
        }
        persist(&mut self.receiver, frame)
    }

    fn commit<T>(
        &mut self,
        complete: &v2::TransferPartitionComplete,
        persist: impl FnOnce(
            &mut V2ArtifactReceiver,
            &v2::TransferPartitionComplete,
        ) -> Result<T, ClientError>,
    ) -> Result<T, ClientError> {
        if self.final_acknowledged {
            return Err(ClientError::UnexpectedMessage);
        }
        let result = persist(&mut self.receiver, complete)?;
        #[cfg(test)]
        drop_synthetic_ack(self.request.job_id, SyntheticAckDrop::Partition)?;
        Ok(result)
    }

    pub(crate) fn record_cancellation_sent(&mut self) {
        self.cancellation_sent = true;
    }

    pub(crate) fn apply(
        &mut self,
        payload: V2SecurePayload,
    ) -> Result<AndroidTransferAction, ClientError> {
        self.apply_observing_control(payload, |_, _| {})
    }

    pub(super) fn apply_observing_control(
        &mut self,
        payload: V2SecurePayload,
        observe: impl FnOnce(AndroidControlFrontier, &crate::v2_job::V2JobRecord),
    ) -> Result<AndroidTransferAction, ClientError> {
        let envelope = match payload {
            V2SecurePayload::BinaryTransferFrame(frame) => {
                return Ok(AndroidTransferAction::Reply(
                    v2::Message::TransferChunkAcknowledgement(
                        self.append(&frame, V2ArtifactReceiver::receive_binary_frame)?,
                    ),
                ));
            }
            V2SecurePayload::Message(envelope) => envelope,
        };
        let job_id = self.request.job_id;
        let action = match envelope.message {
            v2::Message::ExportAccepted(value) => {
                record_android_acceptance(
                    self.jobs,
                    self.request,
                    self.destination,
                    self.accepted.as_ref(),
                    &value,
                )?;
                self.accepted = Some(value);
                AndroidTransferAction::Continue
            }
            v2::Message::ExportProgress(value) => {
                record_android_progress(self.jobs, job_id, &value, observe)?;
                AndroidTransferAction::Continue
            }
            v2::Message::ExportRejected(value) if !self.final_acknowledged => {
                record_android_rejection_observing(self.jobs, job_id, &value, observe)?;
                let error = if value.code == v2::ErrorCode::Cancelled {
                    ClientError::Cancelled
                } else {
                    ClientError::ExportRejected(crate::ExportRejection {
                        code: value.code,
                        phase: value.phase,
                        retryable: value.retryable,
                    })
                };
                AndroidTransferAction::Finished(Err(error))
            }
            v2::Message::TransferSession(session) => {
                let accepted = self
                    .accepted
                    .clone()
                    .ok_or(ClientError::UnexpectedMessage)?;
                self.receiver
                    .prepare(self.request.clone(), accepted, session)?;
                AndroidTransferAction::Continue
            }
            v2::Message::ArtifactManifest(manifest) => {
                self.receiver.store_manifest(manifest)?;
                AndroidTransferAction::Continue
            }
            v2::Message::TransferOpen(open) => AndroidTransferAction::Reply(
                v2::Message::TransferDisposition(self.receiver.disposition(open)?),
            ),
            v2::Message::TransferPartitionComplete(complete) => {
                let acknowledgement =
                    self.commit(&complete, V2ArtifactReceiver::commit_partition)?;
                AndroidTransferAction::Reply(v2::Message::TransferPartitionAcknowledgement(
                    acknowledgement,
                ))
            }
            v2::Message::TransferFinalize(finalize) => {
                let acknowledgement = self.finalize(&finalize, V2ArtifactReceiver::finalize)?;
                AndroidTransferAction::Reply(v2::Message::TransferFinalAcknowledgement(
                    acknowledgement,
                ))
            }
            v2::Message::CompletionConfirmed(payload)
                if payload.job_id == job_id && self.final_acknowledged =>
            {
                self.receiver.acknowledge_completion(job_id)?;
                self.jobs.clear_cancellation_request(job_id);
                AndroidTransferAction::Finished(self.receiver.receipt(job_id))
            }
            v2::Message::CancelAcknowledged(payload)
                if payload.job_id == job_id && self.cancellation_sent =>
            {
                self.jobs.mark_cancelled(job_id)?;
                AndroidTransferAction::Finished(Err(ClientError::Cancelled))
            }
            v2::Message::Ping(v2::Empty {}) => {
                AndroidTransferAction::Reply(v2::Message::Pong(v2::Empty {}))
            }
            _ => return Err(ClientError::UnexpectedMessage),
        };
        Ok(action)
    }
}

pub(crate) async fn poll_android_transfer_payload(
    channel: &mut SecureChannel,
    deadline: Instant,
) -> Result<Option<V2SecurePayload>, ClientError> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(ClientError::TimedOut);
    }
    match timeout(
        remaining.min(CANCELLATION_POLL_INTERVAL),
        channel.receive_v2_payload(),
    )
    .await
    {
        Ok(result) => result.map(Some),
        Err(_) => Ok(None),
    }
}
