use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};

use super::{PrivateAndroidRunner, read_frame, write_frame};
use crate::{ClientError, direct::PairingResult};

/// Native listener address metadata that already appears in the CLI pairing receipt.
#[derive(Serialize)]
pub struct PairingReceiptAddress<'a> {
    pub address: &'a str,
    pub interface: &'a str,
    pub tailscale: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectedReceipt {
    receipt: String,
}

impl PrivateAndroidRunner {
    /// Project only the public receipt metadata after native pairing is complete.
    /// Credentials, pairing codes and pending state stay entirely within native pairing.
    ///
    /// # Errors
    ///
    /// Returns an error if the pinned runner cannot start or its receipt differs from native.
    pub async fn project_pairing_receipt(
        &self,
        pair: &PairingResult,
        addresses: &[PairingReceiptAddress<'_>],
    ) -> Result<String, ClientError> {
        let deadline = Instant::now() + Duration::from_secs(30);
        timeout_at(deadline, async {
            let mut io = self.start(deadline).await?;
            let installation_id = pair.device.installation_id.0.to_string();
            let display_name = &pair.device.display_name;
            let platform = pair.source.wire_name();
            write_frame(&mut io.input, json!({ "version":1, "pairing":{
                "installationId":installation_id,
                "displayName":display_name,
                "platform":platform,
                "port":pair.port,
                "addresses":addresses,
            }})).await?;
            let output: ProjectedReceipt = read_frame(&mut io.output).await?;
            io.finish().await?;
            let expected = json!({
                "device":{"installation_id":installation_id,"name":display_name,"platform":platform},
                "listener":{"addresses":addresses,"port":pair.port,"service_type":Value::Null,"transport":"manual-ip"},
                "schema":"healthmd.direct_pairing_result","schema_version":1,"status":"success",
            });
            let expected = serde_json::to_string_pretty(&expected).map_err(|_| ClientError::UnexpectedMessage)?;
            if output.receipt.strip_suffix('\n') != Some(expected.as_str()) {
                return Err(ClientError::UnexpectedMessage);
            }
            Ok(output.receipt)
        }).await.map_err(|_| ClientError::TimedOut)?
    }
}
