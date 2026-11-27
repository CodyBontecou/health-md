//! Admission for the protected OAuth and export entries in a retained Windows preview slot.

use std::collections::BTreeMap;

use healthmd_protocol::transfer::{is_sha256, sha256_hex};
use serde::Deserialize;

use crate::ClientError;

const RUNTIME: &str = "runtime/node.exe";
const ENTRY: &str = "preview/dist/desktop/internal/private-oauth-http-main.mjs";
const DISPATCHER: &str = "install/dispatcher.exe";
const EXPORT_LAUNCHER: &str = "install/export-launcher.exe";
const EXPORT_ENTRY: &str = "preview/dist/desktop/internal/private-export-result-runner.mjs";
const OAUTH_LAUNCHER: &str = "install/oauth-launcher.exe";
const LAUNCHERS: [&str; 2] = [
    "bin/healthmd-js-preview.exe",
    "bin/healthmd-mcp-js-preview.exe",
];
const REQUIRED: [&str; 9] = [
    RUNTIME,
    ENTRY,
    DISPATCHER,
    LAUNCHERS[0],
    LAUNCHERS[1],
    "preview/package.json",
    "preview/dist/desktop/main.js",
    "preview/dist/desktop/mcp-launcher-main.js",
    "licenses/node.LICENSE",
];
const MIB: u64 = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlotManifest {
    schema: String,
    target: String,
    version: String,
    runtime: Runtime,
    preview_archive_sha256: String,
    roles: Roles,
    windows_launcher_sha256: String,
    windows_dispatcher_sha256: String,
    windows_oauth_launcher_sha256: Option<String>,
    windows_export_launcher_sha256: Option<String>,
    #[serde(deserialize_with = "unique_members")]
    files: BTreeMap<String, Member>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Runtime {
    version: String,
    archive_sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Roles {
    #[serde(rename = "healthmd-js-preview")]
    cli: String,
    #[serde(rename = "healthmd-mcp-js-preview")]
    mcp: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Member {
    bytes: u64,
    sha256: String,
    mode: u32,
}

fn unique_members<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<String, Member>, D::Error> {
    struct Members;
    impl<'de> serde::de::Visitor<'de> for Members {
        type Value = BTreeMap<String, Member>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a manifest map with unique member paths")
        }

        fn visit_map<A: serde::de::MapAccess<'de>>(
            self,
            mut map: A,
        ) -> Result<Self::Value, A::Error> {
            let mut files = BTreeMap::new();
            while let Some((name, member)) = map.next_entry()? {
                if files.len() == 1030 || files.insert(name, member).is_some() {
                    return Err(serde::de::Error::custom(
                        "duplicate or excessive slot members",
                    ));
                }
            }
            Ok(files)
        }
    }
    deserializer.deserialize_map(Members)
}

fn reserved(component: &str) -> bool {
    let base = component
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || (base.starts_with("com") || base.starts_with("lpt"))
        && base.len() == 4
        && base.as_bytes()[3].is_ascii_digit()
}

fn preview_member(name: &str) -> bool {
    name == "preview/package.json"
        || name == "preview/README.md"
        || name.starts_with("preview/dist/")
            && name.len() <= 250
            && name.split('/').all(|component| {
                component
                    .as_bytes()
                    .first()
                    .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
                    && component
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
                    && !component.ends_with('.')
                    && !reserved(component)
            })
            && name
                .rsplit_once('.')
                .is_some_and(|(_, suffix)| matches!(suffix, "js" | "mjs" | "ts" | "json" | "md"))
}

fn parse_manifest(bytes: &[u8], pin: &str) -> Result<SlotManifest, ClientError> {
    if bytes.len() > 2 * MIB as usize || !is_sha256(pin) || sha256_hex(bytes) != pin {
        return Err(ClientError::UnexpectedMessage);
    }
    let manifest: SlotManifest =
        serde_json::from_slice(bytes).map_err(|_| ClientError::MalformedPacket)?;
    if manifest.schema != "healthmd.desktop_preview/v1"
        || manifest.target != "x86_64-pc-windows-msvc"
        || manifest.version.split('.').count() != 3
        || !manifest
            .version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        || manifest.runtime.version != "26.13.0"
        || manifest.runtime.archive_sha256
            != "dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a"
        || !is_sha256(&manifest.preview_archive_sha256)
        || manifest.roles.cli != "dist/desktop/main.js"
        || manifest.roles.mcp != "dist/desktop/mcp-launcher-main.js"
        || !is_sha256(&manifest.windows_launcher_sha256)
        || !is_sha256(&manifest.windows_dispatcher_sha256)
        || manifest.windows_launcher_sha256 == manifest.windows_dispatcher_sha256
        || !REQUIRED
            .iter()
            .all(|name| manifest.files.contains_key(*name))
        || !manifest.files.contains_key("licenses/healthmd.LICENSE")
    {
        return Err(ClientError::UnexpectedMessage);
    }
    let oauth = manifest.windows_oauth_launcher_sha256.as_deref();
    if let Some(pin) = oauth {
        if !is_sha256(pin)
            || pin == manifest.windows_launcher_sha256
            || pin == manifest.windows_dispatcher_sha256
            || manifest
                .files
                .get(OAUTH_LAUNCHER)
                .is_none_or(|file| file.sha256 != pin)
        {
            return Err(ClientError::UnexpectedMessage);
        }
    }
    let export = manifest.windows_export_launcher_sha256.as_deref();
    if let Some(pin) = export
        && (!is_sha256(pin)
            || pin == manifest.windows_launcher_sha256
            || pin == manifest.windows_dispatcher_sha256
            || Some(pin) == oauth
            || manifest.files.get(EXPORT_LAUNCHER).is_none_or(|file| {
                file.sha256 != pin || file.bytes > 2 * MIB
            })
            || !manifest.files.contains_key(EXPORT_ENTRY))
    {
        return Err(ClientError::UnexpectedMessage);
    }
    let mut spellings = BTreeMap::new();
    let mut total = 0;
    for (name, member) in &manifest.files {
        let executable = name == RUNTIME
            || name == DISPATCHER
            || LAUNCHERS.contains(&name.as_str())
            || (oauth.is_some() && name == OAUTH_LAUNCHER)
            || (export.is_some() && name == EXPORT_LAUNCHER);
        if !(executable
            || preview_member(name)
            || matches!(
                name.as_str(),
                "licenses/node.LICENSE" | "licenses/healthmd.LICENSE"
            ))
            || member.mode != if executable { 0o755 } else { 0o644 }
            || member.bytes > if name == RUNTIME { 256 * MIB } else { 16 * MIB }
            || !is_sha256(&member.sha256)
        {
            return Err(ClientError::UnexpectedMessage);
        }
        total += member.bytes;
        for (spelling, directory) in std::iter::once((name.as_str(), false)).chain(
            name.match_indices('/')
                .map(|(offset, _)| (&name[..offset], true)),
        ) {
            let value = (spelling, directory);
            if spellings
                .insert(spelling.to_ascii_lowercase(), value)
                .is_some_and(|old| old != value)
            {
                return Err(ClientError::UnexpectedMessage);
            }
        }
    }
    if total > 320 * MIB
        || LAUNCHERS
            .iter()
            .any(|name| manifest.files[*name].sha256 != manifest.windows_launcher_sha256)
        || manifest.files[DISPATCHER].sha256 != manifest.windows_dispatcher_sha256
    {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok(manifest)
}

#[derive(Debug, PartialEq, Eq)]
enum LoaderMember {
    Runtime,
    System,
}

// Normalize only the drive namespace and letter case. The native check also
// compares this spelling with the canonical path and rejects reparse points.
fn loader_path_key(path: &str) -> Option<String> {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let [drive, b':', b'\\', ..] = path.as_bytes() else {
        return None;
    };
    if !drive.is_ascii_alphabetic() {
        return None;
    }
    let tail = &path[3..];
    if tail.split('\\').any(|part| {
        part.is_empty()
            || part.ends_with(['.', ' '])
            || reserved(part)
            || part
                .chars()
                .any(|ch| ch.is_control() || "/:*?\"<>|".contains(ch))
    }) {
        return None;
    }
    Some(path.to_ascii_lowercase())
}

fn loader_member(path: &str, runtime: &str, system: &str) -> Option<LoaderMember> {
    if path == runtime {
        return Some(LoaderMember::Runtime);
    }
    let (parent, file) = path.rsplit_once('\\')?;
    (parent == system && file.ends_with(".dll")).then_some(LoaderMember::System)
}

#[cfg(all(windows, target_arch = "x86_64"))]
mod ntfs;
#[cfg(all(windows, target_arch = "x86_64"))]
pub use ntfs::{WindowsInstalledOAuthSlot, WindowsSettledResultFixture};
mod result_reports;
#[cfg(all(windows, target_arch = "x86_64"))]
pub use result_reports::WindowsSettledResultRole;
#[cfg(all(windows, target_arch = "x86_64"))]
mod process;
#[cfg(all(windows, target_arch = "x86_64"))]
pub use process::{PrivateExportResultRunner, PrivateOAuthPreviewRunner};

#[cfg(test)]
mod tests;
