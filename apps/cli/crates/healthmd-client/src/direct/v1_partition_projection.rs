use chrono::SecondsFormat;
use healthmd_protocol::models::{TransferPartition, TransferSession};
use serde_json::{Value, json};

pub(super) fn partition_projection(value: &TransferPartition) -> Value {
    let mut output = serde_json::to_value(value).unwrap();
    output["index"] = json!(value.index.to_string());
    output["byteCount"] = json!(value.byte_count.to_string());
    output["chunkCount"] = json!(value.chunk_count.to_string());
    if let Some(segment) = &value.item_segment {
        output["itemSegment"]["offset"] = json!(segment.offset.to_string());
        output["itemSegment"]["itemByteCount"] = json!(segment.item_byte_count.to_string());
    }
    output
}

pub(super) fn session_projection(value: &TransferSession) -> Value {
    let mut output = serde_json::to_value(value).unwrap();
    output["partitionTargetBytes"] = json!(value.partition_target_bytes.to_string());
    output["createdAt"] = json!(value.created_at.to_rfc3339_opts(SecondsFormat::Nanos, true));
    output
}
