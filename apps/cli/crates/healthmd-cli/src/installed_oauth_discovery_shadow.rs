//! Read-only comparison for a compile-time admitted synthetic loopback listener.

use std::{
    fs,
    os::unix::fs::MetadataExt as _,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use healthmd_client::direct::PrivateAgentDataRunner;
use healthmd_mcp::{
    auth::OAuthResourceServerConfig,
    transport::oauth_http::{OAuthDiscoveryObservation, OAuthDiscoveryObserver},
};
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex};
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    time::{Instant, timeout_at},
};

include!(env!("HEALTHMD_INSTALLED_OAUTH_DISCOVERY_SHADOW_CONFIG"));

const LIMIT: usize = 16;

pub(super) fn observer(config: &OAuthResourceServerConfig) -> Option<Arc<OAuthDiscoveryObserver>> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let argv = args
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()?;
    let data_root = Path::new(QUALIFICATION_DATA_ROOT);
    if argv != ADMITTED_ARGV
        || config.resource.as_str() != QUALIFICATION_RESOURCE
        || config.owner_subject.as_deref() != Some(QUALIFICATION_OWNER)
        || std::env::var_os("HEALTHMD_CLI_DATA_DIR").as_deref() != Some(data_root.as_os_str())
    {
        return None;
    }
    let metadata = fs::symlink_metadata(data_root).ok()?;
    if data_root.canonicalize().ok()? != data_root
        || !metadata.is_dir()
        || metadata.mode() & 0o077 != 0
    {
        return None;
    }

    let configuration = json!({
        "resource": config.resource.as_str(),
        "resourceMetadataUrl": config.protected_resource_metadata_url().as_str(),
        "authorizationServers": config.authorization_servers.iter().map(url::Url::as_str).collect::<Vec<_>>(),
        "scopesSupported": config.scopes_supported,
        "requiredScopes": config.required_scopes,
    });
    let (sender, mut receiver) = mpsc::channel(LIMIT);
    let admitted = AtomicUsize::new(0);
    tokio::spawn(async move {
        while let Some((action, expected)) = receiver.recv().await {
            let frame = json!({
                "version": 1, "role": "oauth_discovery_compare", "action": action,
                "configuration": configuration,
            });
            let result = compare(frame, expected).await;
            eprintln!("healthmd OAuth discovery shadow: {action} {result}");
        }
    });
    Some(Arc::new(move |response: OAuthDiscoveryObservation<'_>| {
        if admitted
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < LIMIT).then_some(count + 1)
            })
            .is_err()
        {
            return;
        }
        let Ok(body) = serde_json::to_string(response.body) else {
            return;
        };
        let native =
            json!({ "status": response.status, "headers": response.headers, "body": body });
        if let Ok(bytes) = canonical_json(&native) {
            let _ = sender.try_send((
                response.action,
                json!({ "bytes": bytes.len(), "sha256": sha256_hex(&bytes) }),
            ));
        }
    }))
}

async fn compare(frame: Value, expected: Value) -> &'static str {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        return "unavailable";
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    let Ok(mut child) = runner.start(deadline).await else {
        return "unavailable";
    };
    let Ok(Ok(observed)) = timeout_at(deadline, async {
        child.send(frame).await?;
        child.receive().await
    })
    .await
    else {
        let _ = child.terminate().await;
        return "unavailable";
    };
    if child.close(deadline).await.is_err() {
        return "unavailable";
    }
    if observed == expected {
        "match"
    } else {
        "mismatch"
    }
}
