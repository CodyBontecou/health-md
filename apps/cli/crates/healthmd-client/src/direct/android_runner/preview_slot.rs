use std::{
    fs::{self, File},
    io::Read as _,
    os::unix::fs::MetadataExt as _,
    path::{Path, PathBuf},
    sync::Arc,
};

use healthmd_protocol::transfer::{is_sha256, sha256_hex};
use rustix::fs::{Mode, OFlags, open, openat};

use super::PrivateAndroidRunnerPins;
use crate::ClientError;

const MAX_MANIFEST: u64 = 2 * 1024 * 1024;

/// A retained Unix preview slot and its independently supplied payload pins.
/// The installer owns the private root and retains the slot across activation.
#[derive(Clone)]
pub struct InstalledPreviewSlot {
    root: PathBuf,
    directory: Arc<File>,
    identity: String,
    manifest_sha256: String,
    pub(super) pins: PrivateAndroidRunnerPins,
}

impl InstalledPreviewSlot {
    /// Bind an exact installer slot without consulting the mutable active selector.
    ///
    /// # Errors
    ///
    /// Rejects invalid digests, replaced directories, or changed installer records.
    pub fn open(
        root: &Path,
        archive: &str,
        manifest_sha256: &str,
        pins: PrivateAndroidRunnerPins,
    ) -> Result<Self, ClientError> {
        if !is_sha256(archive)
            || !is_sha256(manifest_sha256)
            || root.file_name().and_then(|value| value.to_str()) != Some(archive)
            || !dunce::canonicalize(root).is_ok_and(|resolved| resolved == root)
        {
            return Err(ClientError::UnexpectedMessage);
        }
        let directory = open(
            root,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|_| ClientError::UnexpectedMessage)?;
        let slot = Self {
            root: root.to_owned(),
            directory: Arc::new(File::from(directory)),
            identity: format!("{archive}\n{manifest_sha256}\n"),
            manifest_sha256: manifest_sha256.into(),
            pins,
        };
        slot.verify()?;
        Ok(slot)
    }

    pub(super) fn node(&self) -> PathBuf {
        self.root.join("runtime/node")
    }

    pub(super) fn preview(&self) -> PathBuf {
        self.root.join("preview")
    }

    pub(super) fn verify(&self) -> Result<(), ClientError> {
        self.check_location()?;
        if self.read_record(".archive", 130)? != self.identity.as_bytes()
            || sha256_hex(&self.read_record("manifest.json", MAX_MANIFEST)?) != self.manifest_sha256
        {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(())
    }

    pub(super) fn check_location(&self) -> Result<(), ClientError> {
        let held = self
            .directory
            .metadata()
            .map_err(|_| ClientError::UnexpectedMessage)?;
        let current =
            fs::symlink_metadata(&self.root).map_err(|_| ClientError::UnexpectedMessage)?;
        if !current.is_dir()
            || current.mode() & 0o022 != 0
            || (current.dev(), current.ino()) != (held.dev(), held.ino())
        {
            return Err(ClientError::UnexpectedMessage);
        }
        check_payload_mode(&self.root.join("runtime"), true)?;
        check_payload_mode(&self.preview(), true)?;
        Ok(())
    }

    fn read_record(&self, name: &str, limit: u64) -> Result<Vec<u8>, ClientError> {
        let file = openat(
            &*self.directory,
            name,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map(File::from)
        .map_err(|_| ClientError::UnexpectedMessage)?;
        let info = file
            .metadata()
            .map_err(|_| ClientError::UnexpectedMessage)?;
        if !info.is_file() || info.mode() & 0o222 != 0 || info.nlink() != 1 || info.len() > limit {
            return Err(ClientError::UnexpectedMessage);
        }
        let mut bytes = Vec::new();
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| ClientError::UnexpectedMessage)?;
        if bytes.len() as u64 != info.len() {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(bytes)
    }
}

pub(super) fn check_payload_mode(path: &Path, directory: bool) -> Result<(), ClientError> {
    let info = fs::symlink_metadata(path).map_err(|_| ClientError::UnexpectedMessage)?;
    let valid = if directory {
        info.is_dir() && info.mode() & 0o022 == 0
    } else {
        info.is_file() && info.nlink() == 1 && info.mode() & 0o222 == 0
    };
    if valid {
        Ok(())
    } else {
        Err(ClientError::UnexpectedMessage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    #[test]
    fn an_admitted_slot_rejects_a_replacement_with_identical_records() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let archive = "a".repeat(64);
        let manifest = b"synthetic manifest";
        let digest = sha256_hex(manifest);
        let slot = root.join(&archive);
        let populate = || {
            fs::create_dir(&slot).unwrap();
            fs::create_dir(slot.join("runtime")).unwrap();
            fs::create_dir(slot.join("preview")).unwrap();
            for (name, bytes) in [
                (".archive", format!("{archive}\n{digest}\n").into_bytes()),
                ("manifest.json", manifest.to_vec()),
            ] {
                let record = slot.join(name);
                fs::write(&record, bytes).unwrap();
                fs::set_permissions(record, fs::Permissions::from_mode(0o444)).unwrap();
            }
        };
        let pins = || PrivateAndroidRunnerPins {
            runtime_sha256: "b".repeat(64),
            package_sha256: "c".repeat(64),
            runtime_libraries: Default::default(),
        };
        populate();
        let admitted = InstalledPreviewSlot::open(&slot, &archive, &digest, pins()).unwrap();
        fs::rename(&slot, root.join("held")).unwrap();
        populate();

        assert!(admitted.verify().is_err());
        assert!(InstalledPreviewSlot::open(&slot, &archive, &digest, pins()).is_ok());
    }
}
