#[cfg(unix)]
use healthmd_protocol::transfer::TransferNegotiation;
use healthmd_protocol::wire::TransferCapabilities;
use serde_json::{Value, json};

pub(super) fn frame(local: &TransferCapabilities, peer: &TransferCapabilities) -> Option<Value> {
    [local, peer]
        .iter()
        .all(|offer| offer.protocol_versions.len() <= 32 && offer.binary_frame_versions.len() <= 32)
        .then(|| {
            json!({
                "version": 1, "role": "direct_v1_transfer_negotiation_compare",
                "local": offer(local), "peer": offer(peer),
            })
        })
}

fn offer(value: &TransferCapabilities) -> Value {
    json!({
        "protocolVersions": value.protocol_versions,
        "binaryFrameVersions": value.binary_frame_versions,
        "minimumPartitionBytes": value.minimum_partition_bytes.to_string(),
        "preferredPartitionBytes": value.preferred_partition_bytes.to_string(),
        "maximumPartitionBytes": value.maximum_partition_bytes.to_string(),
        "maximumInFlightChunks": value.maximum_in_flight_chunks,
    })
}

#[cfg(unix)]
pub(super) fn decode(reply: &Value) -> Option<Option<TransferNegotiation>> {
    let fields = reply.as_object().filter(|fields| fields.len() == 1)?;
    let result = fields.get("negotiated")?;
    if result.is_null() {
        return Some(None);
    }
    let fields = result.as_object().filter(|fields| fields.len() == 4)?;
    let target = fields.get("partitionTargetBytes")?.as_str()?;
    let partition_target_bytes: i64 = target.parse().ok()?;
    if partition_target_bytes.to_string() != target {
        return None;
    }
    Some(Some(TransferNegotiation {
        protocol_version: i32::try_from(fields.get("protocolVersion")?.as_i64()?).ok()?,
        binary_frame_version: i32::try_from(fields.get("binaryFrameVersion")?.as_i64()?).ok()?,
        partition_target_bytes,
        maximum_in_flight_chunks: i32::try_from(fields.get("maximumInFlightChunks")?.as_i64()?)
            .ok()?,
    }))
}
