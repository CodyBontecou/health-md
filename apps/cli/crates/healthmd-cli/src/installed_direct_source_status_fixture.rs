//! Explicitly provisioned loopback fixture for the installed status comparison.

use std::{path::Path, sync::Mutex};

use healthmd_client::{
    ClientError, credentials::CredentialStore, direct::DirectClient, storage::StorageLayout,
    trust::TrustState,
};
use secrecy::{ExposeSecret as _, SecretString};
use uuid::Uuid;

use super::{
    ADMISSIONS, FIXTURE_TRUST, FIXTURE_WAKE_ENROLLMENTS, QUALIFICATION_STORE_ROOT,
    qualification_store,
};

pub(crate) fn fixture_invocation_allowed() -> bool {
    qualification_store()
        && ADMISSIONS
            .iter()
            .any(|(_, expected, _)| std::env::args_os().skip(1).eq(expected.iter().copied()))
}

pub(crate) fn fixture_client(
    device: Option<Uuid>,
    port: u16,
) -> Result<DirectClient<SyntheticTrust>, ClientError> {
    let selected = device
        .filter(|_| port != 0 && qualification_store())
        .ok_or_else(refused)?;
    let pinned: TrustState = serde_json::from_str(FIXTURE_TRUST).map_err(|_| refused())?;
    let selected_id = selected.to_string();
    if pinned.client(selected).is_none()
        || !ADMISSIONS.iter().any(|(peer, expected, _)| {
            *peer == selected_id && std::env::args_os().skip(1).eq(expected.iter().copied())
        })
    {
        return Err(refused());
    }
    DirectClient::with_credentials(
        StorageLayout {
            root: Path::new(QUALIFICATION_STORE_ROOT).to_owned(),
        },
        SyntheticTrust {
            current: Mutex::new(SecretString::from(FIXTURE_TRUST.to_owned())),
            pinned,
            selected,
        },
    )
    .map(DirectClient::with_loopback_reads)
}

pub(crate) struct SyntheticTrust {
    pinned: TrustState,
    selected: Uuid,
    current: Mutex<SecretString>,
}

fn refused() -> ClientError {
    ClientError::CredentialStore("Synthetic status trust refused".into())
}

#[async_trait::async_trait]
impl CredentialStore for SyntheticTrust {
    async fn get(&self, account: &str) -> Result<Option<SecretString>, ClientError> {
        if account != "trust-state-v1" {
            return Ok(None);
        }
        Ok(Some(self.current.lock().map_err(|_| refused())?.clone()))
    }

    async fn set(&self, account: &str, value: SecretString) -> Result<(), ClientError> {
        if account != "trust-state-v1" {
            return Err(refused());
        }
        let mut candidate: TrustState =
            serde_json::from_str(value.expose_secret()).map_err(|_| refused())?;
        let mut saved = self.current.lock().map_err(|_| refused())?;
        let current: TrustState =
            serde_json::from_str(saved.expose_secret()).map_err(|_| refused())?;
        // Native reads and reserializes this state before writing it back.
        // Project the baseline through that same timestamp codec.
        let current: TrustState = serde_json::to_vec(&current)
            .and_then(|bytes| serde_json::from_slice(&bytes))
            .map_err(|_| refused())?;
        let current_selected = current.client(self.selected).ok_or_else(refused)?;
        let pinned_selected = self.pinned.client(self.selected).ok_or_else(refused)?;
        let candidate_selected = candidate
            .trusted_clients
            .iter_mut()
            .find(|peer| peer.installation_id.0 == self.selected)
            .ok_or_else(refused)?;
        if candidate_selected.last_connected_at < current_selected.last_connected_at {
            return Err(refused());
        }
        if candidate_selected.wake != current_selected.wake {
            let selected_id = self.selected.to_string();
            let approved = current_selected.wake.is_none()
                && candidate_selected.wake.as_ref().is_some_and(|wake| {
                    wake.enrolled_at >= current_selected.paired_at
                        && FIXTURE_WAKE_ENROLLMENTS.iter().any(|(peer, id, key)| {
                            *peer == selected_id && *id == wake.wake_id && *key == wake.wake_key
                        })
                });
            if !approved {
                return Err(refused());
            }
        }
        candidate_selected.last_connected_at = pinned_selected.last_connected_at;
        candidate_selected.wake.clone_from(&pinned_selected.wake);
        // Native reconnect replaces the selected record and appends it to the trust list.
        let mut expected = self.pinned.clone();
        expected.save_client(pinned_selected.clone())?;
        if candidate != expected {
            return Err(refused());
        }
        *saved = value;
        Ok(())
    }

    async fn delete(&self, _: &str) -> Result<(), ClientError> {
        Err(refused())
    }
}

#[cfg(test)]
#[tokio::test]
async fn synthetic_trust_admits_native_timestamp_round_trip() {
    use chrono::{DateTime, TimeDelta};

    let pinned: TrustState = serde_json::from_str(FIXTURE_TRUST).unwrap();
    let selected: Uuid = ADMISSIONS[0].0.parse().unwrap();
    let mut record = pinned.client(selected).unwrap().clone();
    record.last_connected_at = DateTime::from_timestamp(1_795_642_200, 500_001_000).unwrap();
    let mut current = pinned.clone();
    current.save_client(record).unwrap();
    let original = serde_json::to_string(&current).unwrap();
    let mut native: TrustState = serde_json::from_str(&original).unwrap();
    let repeated = serde_json::to_string(&native).unwrap();
    let decoded: TrustState = serde_json::from_str(&repeated).unwrap();
    assert!(
        decoded.client(selected).unwrap().last_connected_at
            < native.client(selected).unwrap().last_connected_at
    );

    let store = SyntheticTrust {
        pinned,
        selected,
        current: Mutex::new(SecretString::from(original)),
    };
    store
        .set("trust-state-v1", SecretString::from(repeated))
        .await
        .unwrap();

    let mut older = native.client(selected).unwrap().clone();
    older.last_connected_at -= TimeDelta::seconds(1);
    native.save_client(older).unwrap();
    let regression = SecretString::from(serde_json::to_string(&native).unwrap());
    assert!(store.set("trust-state-v1", regression).await.is_err());
}
