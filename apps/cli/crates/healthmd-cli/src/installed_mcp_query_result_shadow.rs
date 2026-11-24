//! Build-only admission for pinned synthetic native stdio exchanges.

use std::{fs, os::unix::fs::MetadataExt as _, path::Path};

use healthmd_cli::{
    mcp::{self, FrozenQueryResult, ServeError, ServeOptions},
    mcp_export_shadow::ResultComparison,
};
use healthmd_client::{direct::PrivateAgentDataRunner, storage::StorageLayout};
use healthmd_protocol::transfer::sha256_hex;
use tokio::sync::mpsc;

include!(env!("HEALTHMD_INSTALLED_MCP_QUERY_RESULT_SHADOW_CONFIG"));

pub(super) async fn serve(options: ServeOptions, read_only: bool) -> Result<(), ServeError> {
    let Some(installation) = admit(read_only) else {
        return if read_only {
            mcp::serve_read_only(options).await
        } else {
            mcp::serve(options).await
        };
    };
    let (report, mut outcomes) = mpsc::channel(1);
    let logger = tokio::spawn(async move {
        while let Some(outcome) = outcomes.recv().await {
            let status = match outcome {
                ResultComparison::Match => "match",
                ResultComparison::Mismatch => "mismatch",
                ResultComparison::Unavailable => "unavailable",
                ResultComparison::Skipped => continue,
            };
            eprintln!("healthmd MCP query result shadow: {status}");
        }
    });
    let result = mcp::serve_with_frozen_query_result_comparisons(
        options,
        read_only,
        installation,
        WITNESSES,
        report,
    )
    .await;
    let _ = logger.await;
    result
}

fn admit(read_only: bool) -> Option<PrivateAgentDataRunner> {
    let expected = if read_only {
        READ_ONLY_ARGV
    } else {
        DIRECT_ARGV
    };
    if !std::env::args_os().skip(1).eq(expected.iter().copied())
        || std::env::var_os("HEALTHMD_WAKE_TIMEOUT").as_deref() != Some("0".as_ref())
        || !qualification_store()
    {
        return None;
    }
    PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST).ok()
}

fn qualification_store() -> bool {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    if !StorageLayout::discover().is_ok_and(|layout| layout.root == root)
        || !root.canonicalize().is_ok_and(|path| path == root)
        || !root
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return false;
    }
    let identity = root.join("identity.json");
    identity
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.nlink() == 1 && metadata.len() <= 4096)
        && fs::read(identity).is_ok_and(|bytes| sha256_hex(&bytes) == QUALIFICATION_IDENTITY_SHA256)
}
