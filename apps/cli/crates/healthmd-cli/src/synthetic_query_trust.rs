//! In-memory credentials for explicitly provisioned synthetic query peers.

pub struct SyntheticTrust {
    pinned: healthmd_client::trust::TrustState,
    current: std::sync::Mutex<secrecy::SecretString>,
}

impl SyntheticTrust {
    pub fn new(value: &str) -> Result<Self, healthmd_client::ClientError> {
        let pinned = serde_json::from_str(value).map_err(|_| synthetic_trust_error())?;
        Ok(Self {
            pinned,
            current: std::sync::Mutex::new(secrecy::SecretString::from(value.to_owned())),
        })
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    pub fn admits_only(&self, source: uuid::Uuid) -> bool {
        self.pinned.trusted_clients.len() == 1 && self.pinned.client(source).is_some()
    }
}

fn synthetic_trust_error() -> healthmd_client::ClientError {
    healthmd_client::ClientError::CredentialStore(
        "Synthetic trust changed outside the pinned peer".into(),
    )
}

#[async_trait::async_trait]
impl healthmd_client::credentials::CredentialStore for SyntheticTrust {
    async fn get(
        &self,
        account: &str,
    ) -> Result<Option<secrecy::SecretString>, healthmd_client::ClientError> {
        if account != "trust-state-v1" {
            return Ok(None);
        }
        Ok(Some(
            self.current
                .lock()
                .map_err(|_| synthetic_trust_error())?
                .clone(),
        ))
    }

    async fn set(
        &self,
        account: &str,
        value: secrecy::SecretString,
    ) -> Result<(), healthmd_client::ClientError> {
        use secrecy::ExposeSecret as _;

        let mut candidate: healthmd_client::trust::TrustState =
            serde_json::from_str(value.expose_secret()).map_err(|_| synthetic_trust_error())?;
        // Native reconnect persists its observation time before acknowledging the peer.
        for peer in &mut candidate.trusted_clients {
            if let Some(pinned) = self.pinned.client(peer.installation_id.0) {
                peer.last_connected_at = pinned.last_connected_at;
            }
        }
        if account != "trust-state-v1" || candidate != self.pinned {
            return Err(synthetic_trust_error());
        }
        *self.current.lock().map_err(|_| synthetic_trust_error())? = value;
        Ok(())
    }

    async fn delete(&self, _: &str) -> Result<(), healthmd_client::ClientError> {
        Err(synthetic_trust_error())
    }
}
