use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, Metadata},
    io::Read as _,
    os::unix::fs::{MetadataExt as _, PermissionsExt as _},
    path::{Component, Path, PathBuf},
};

use healthmd_protocol::transfer::{is_sha256, sha256_hex};
use serde::Deserialize;

use super::{PrivateAndroidRunnerPins, VerificationBudget};
use crate::ClientError;

const MANIFEST: &str = "runner-manifest.json";
const NODE: &str = "runtime/bin/node";
const PREVIEW: &str = "preview";
const MAX_MANIFEST_BYTES: u64 = 128 * 1024;
const MAX_LAYOUT_ENTRIES: usize = 8192;

#[derive(Clone)]
pub(super) struct BundleCustody {
    root: PathBuf,
    manifest_sha256: String,
}

/// The manifest supplies content pins. Its digest comes from the installer, outside the bundle.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    runtime_sha256: String,
    package_sha256: String,
    runtime_libraries: Vec<Library>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Library {
    path: PathBuf,
    sha256: String,
}

impl BundleCustody {
    pub(super) fn open(root: &Path, manifest_sha256: &str) -> Result<Self, ClientError> {
        if !root.is_absolute() || !is_sha256(manifest_sha256) || !readonly_metadata(root)?.is_dir()
        {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(Self {
            root: dunce::canonicalize(root).map_err(|_| ClientError::UnexpectedMessage)?,
            manifest_sha256: manifest_sha256.into(),
        })
    }

    pub(super) fn node(&self) -> PathBuf {
        self.root.join(NODE)
    }

    pub(super) fn preview(&self) -> PathBuf {
        self.root.join(PREVIEW)
    }

    pub(super) fn verify(&self) -> Result<PrivateAndroidRunnerPins, ClientError> {
        self.verify_with_budget(&VerificationBudget::unlimited())
    }

    pub(super) fn verify_with_budget(
        &self,
        budget: &VerificationBudget,
    ) -> Result<PrivateAndroidRunnerPins, ClientError> {
        budget.check()?;
        let manifest_path = self.root.join(MANIFEST);
        let metadata = readonly_metadata(&manifest_path)?;
        if !metadata.is_file() || metadata.len() > MAX_MANIFEST_BYTES {
            return Err(ClientError::UnexpectedMessage);
        }
        let mut bytes = Vec::new();
        File::open(manifest_path)
            .and_then(|file| file.take(MAX_MANIFEST_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|_| ClientError::UnexpectedMessage)?;
        if u64::try_from(bytes.len()).ok() != Some(metadata.len())
            || sha256_hex(&bytes) != self.manifest_sha256
        {
            return Err(ClientError::UnexpectedMessage);
        }
        let manifest: Manifest =
            serde_json::from_slice(&bytes).map_err(|_| ClientError::MalformedPacket)?;
        if manifest.version != 1 {
            return Err(ClientError::UnexpectedMessage);
        }
        let mut runtime_files = BTreeSet::from([PathBuf::from(NODE)]);
        let mut runtime_libraries = BTreeMap::new();
        for library in manifest.runtime_libraries {
            if library.path == Path::new("runtime/lib")
                || !library.path.starts_with("runtime/lib")
                || !library
                    .path
                    .components()
                    .all(|component| matches!(component, Component::Normal(_)))
                || !runtime_files.insert(library.path.clone())
            {
                return Err(ClientError::UnexpectedMessage);
            }
            runtime_libraries.insert(self.root.join(library.path), library.sha256);
        }
        self.check_tree(&mut runtime_files, budget)?;
        if !readonly_metadata(&self.preview().join("package.json"))?.is_file() {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(PrivateAndroidRunnerPins {
            runtime_sha256: manifest.runtime_sha256,
            runtime_libraries,
            package_sha256: manifest.package_sha256,
        })
    }

    fn check_tree(
        &self,
        runtime_files: &mut BTreeSet<PathBuf>,
        budget: &VerificationBudget,
    ) -> Result<(), ClientError> {
        let mut directories = vec![PathBuf::new()];
        let mut entries = 0;
        while let Some(directory) = directories.pop() {
            budget.check()?;
            let path = self.root.join(&directory);
            if !readonly_metadata(&path)?.is_dir() {
                return Err(ClientError::UnexpectedMessage);
            }
            for entry in fs::read_dir(path).map_err(|_| ClientError::UnexpectedMessage)? {
                budget.check()?;
                entries += 1;
                if entries > MAX_LAYOUT_ENTRIES {
                    return Err(ClientError::FrameTooLarge);
                }
                let entry = entry.map_err(|_| ClientError::UnexpectedMessage)?;
                let relative = directory.join(entry.file_name());
                let metadata = readonly_metadata(&entry.path())?;
                if metadata.is_dir() {
                    if relative != Path::new("runtime")
                        && relative != Path::new("runtime/bin")
                        && !relative.starts_with("runtime/lib")
                        && relative != Path::new(PREVIEW)
                        && !relative.starts_with("preview/dist")
                    {
                        return Err(ClientError::UnexpectedMessage);
                    }
                    directories.push(relative);
                } else if relative != Path::new(MANIFEST)
                    && relative != Path::new("preview/package.json")
                    && !relative.starts_with("preview/dist")
                    && !runtime_files.remove(&relative)
                {
                    return Err(ClientError::UnexpectedMessage);
                }
            }
        }
        if !runtime_files.is_empty() {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(())
    }
}

fn readonly_metadata(path: &Path) -> Result<Metadata, ClientError> {
    let metadata = fs::symlink_metadata(path).map_err(|_| ClientError::UnexpectedMessage)?;
    if metadata.permissions().mode() & 0o222 != 0
        || (!metadata.is_dir() && !(metadata.is_file() && metadata.nlink() == 1))
    {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok(metadata)
}
