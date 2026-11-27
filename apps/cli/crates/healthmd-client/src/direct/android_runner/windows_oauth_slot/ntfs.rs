use std::{
    collections::BTreeSet,
    fs,
    path::{Component, Path, PathBuf, Prefix},
};

use sha2::{Digest as _, Sha256};
use winsafe::{HFILE, co, guard::CloseHandleGuard, prelude::kernel_Hfile as _};

use super::{
    super::verification::{VERIFY_CHUNK_BYTES, VerificationBudget},
    *,
};

type Held = CloseHandleGuard<HFILE>;

/// Held Win32 handles for a verified, explicitly selected local NTFS slot.
///
/// This verifies files for a future protected launcher. The launcher must separately constrain
/// DLL resolution and retain this guard for the child lifetime.
pub struct WindowsInstalledOAuthSlot {
    root: PathBuf,
    _handles: Vec<Held>,
    has_oauth_launcher: bool,
    has_export_launcher: bool,
}

impl WindowsInstalledOAuthSlot {
    /// Open the exact installed archive and manifest selected by the native caller.
    ///
    /// The slot uses the installer's `versions/<archive digest>` layout. Moving the active
    /// selector does not change the files this guard has opened.
    pub fn open(
        root: &Path,
        archive_sha256: &str,
        manifest_sha256: &str,
    ) -> Result<Self, ClientError> {
        Self::open_with_budget(
            root,
            archive_sha256,
            manifest_sha256,
            &VerificationBudget::unlimited(),
        )
    }

    pub(super) fn open_with_budget(
        root: &Path,
        archive_sha256: &str,
        manifest_sha256: &str,
        budget: &VerificationBudget,
    ) -> Result<Self, ClientError> {
        budget.check()?;
        if !is_sha256(archive_sha256)
            || !is_sha256(manifest_sha256)
            || root.file_name().and_then(|name| name.to_str()) != Some(archive_sha256)
            || root
                .parent()
                .and_then(Path::file_name)
                .and_then(|name| name.to_str())
                != Some("versions")
        {
            return Err(ClientError::UnexpectedMessage);
        }
        let (root, volume, mut handles) = hold_slot_path(root, budget)?;
        let (binding, length) = open_member(&root.join(".archive"), volume, false, false)?;
        let expected = format!("{archive_sha256}\n{manifest_sha256}\n");
        if length != expected.len() as u64
            || read_small(&binding, length, budget)? != expected.as_bytes()
        {
            return Err(ClientError::UnexpectedMessage);
        }
        handles.push(binding);
        let (manifest_file, length) =
            open_member(&root.join("manifest.json"), volume, false, false)?;
        if length > 2 * MIB {
            return Err(ClientError::FrameTooLarge);
        }
        let manifest = parse_manifest(
            &read_small(&manifest_file, length, budget)?,
            manifest_sha256,
        )?;
        handles.push(manifest_file);
        let directories: BTreeSet<_> = manifest
            .files
            .keys()
            .flat_map(|name| name.match_indices('/').map(|(offset, _)| &name[..offset]))
            .collect();
        for directory in &directories {
            budget.check()?;
            handles.push(open_member(&root.join(directory), volume, true, false)?.0);
        }
        for (name, member) in &manifest.files {
            budget.check()?;
            let (handle, length) = open_member(&root.join(name), volume, false, false)?;
            if length != member.bytes || digest(&handle, length, budget)? != member.sha256 {
                return Err(ClientError::UnexpectedMessage);
            }
            handles.push(handle);
        }

        // Check exact member and directory spelling using the filesystem's own names.
        let mut expected: BTreeSet<_> = manifest.files.keys().map(String::as_str).collect();
        expected.extend(directories.iter().copied());
        expected.extend([".archive", "manifest.json"]);
        for parent in std::iter::once("").chain(directories.iter().copied()) {
            budget.check()?;
            for item in
                fs::read_dir(root.join(parent)).map_err(|_| ClientError::UnexpectedMessage)?
            {
                budget.check()?;
                let name = item
                    .map_err(|_| ClientError::UnexpectedMessage)?
                    .file_name();
                let name = name.to_str().ok_or(ClientError::UnexpectedMessage)?;
                let relative = if parent.is_empty() {
                    name.into()
                } else {
                    format!("{parent}/{name}")
                };
                if !expected.remove(relative.as_str()) {
                    return Err(ClientError::UnexpectedMessage);
                }
            }
        }
        if !expected.is_empty() {
            return Err(ClientError::UnexpectedMessage);
        }
        budget.check()?;
        Ok(Self {
            root,
            _handles: handles,
            has_oauth_launcher: manifest.windows_oauth_launcher_sha256.is_some(),
            has_export_launcher: manifest.windows_export_launcher_sha256.is_some(),
        })
    }

    /// The fixed launcher when the caller selected a manifest with a protected role.
    pub fn launcher_path(&self) -> Option<PathBuf> {
        self.has_oauth_launcher
            .then(|| self.root.join(OAUTH_LAUNCHER))
    }

    pub(super) fn export_launcher_path(&self) -> Option<PathBuf> {
        self.has_export_launcher
            .then(|| self.root.join(EXPORT_LAUNCHER))
    }

    /// The fixed, verified Node executable for the selected slot.
    pub fn runtime_path(&self) -> PathBuf {
        self.root.join(RUNTIME)
    }

    /// The fixed, verified protected entry for the selected slot.
    pub fn entry_path(&self) -> PathBuf {
        self.root.join(ENTRY)
    }
}

/// Held paths for installed, synthetic Windows result observers.
#[doc(hidden)]
pub struct WindowsSettledResultFixture {
    reports: PathBuf,
    query_comparisons: std::sync::atomic::AtomicUsize,
    _handles: Vec<Held>,
}

#[doc(hidden)]
pub enum WindowsSettledResultRole {
    Trust,
    Resume,
    Cancellation,
    McpQuery,
    McpQueryPlan,
    DirectQueryOutput,
    DirectQueryHello,
    DirectQueryRequest,
    DirectQueryReply,
    DirectQueryPlan,
    ExportInvocation,
    JobStatus,
    SourceStatus,
}

impl WindowsSettledResultFixture {
    pub fn open(store: &Path, reports: &Path, identity_sha256: &str) -> Result<Self, ClientError> {
        if store.file_name().and_then(|name| name.to_str()) != Some("synthetic-store")
            || reports.file_name().and_then(|name| name.to_str()) != Some("reports")
            || store.parent() != reports.parent()
        {
            return Err(ClientError::UnexpectedMessage);
        }
        let budget = VerificationBudget::unlimited();
        let (store, volume, mut handles) = hold_slot_path(store, &budget)?;
        let (identity, length) = open_member(&store.join("identity.json"), volume, false, false)?;
        if length > 4096 || digest(&identity, length, &budget)? != identity_sha256 {
            return Err(ClientError::UnexpectedMessage);
        }
        handles.push(identity);
        let (reports, _, report_handles) = hold_slot_path(reports, &budget)?;
        handles.extend(report_handles);
        Ok(Self {
            reports,
            query_comparisons: std::sync::atomic::AtomicUsize::new(0),
            _handles: handles,
        })
    }

    pub fn report(&self, role: WindowsSettledResultRole, verdict: &str) {
        use std::io::Write as _;
        if !matches!(verdict, "match" | "mismatch" | "skipped" | "unavailable") {
            return;
        }
        let indexed = matches!(
            role,
            WindowsSettledResultRole::DirectQueryHello
                | WindowsSettledResultRole::DirectQueryRequest
                | WindowsSettledResultRole::DirectQueryReply
        );
        let role = match role {
            WindowsSettledResultRole::Trust => "trust",
            WindowsSettledResultRole::Resume => "resume",
            WindowsSettledResultRole::Cancellation => "cancel",
            WindowsSettledResultRole::McpQuery => "mcp-query",
            WindowsSettledResultRole::McpQueryPlan => "mcp-query-plan",
            WindowsSettledResultRole::DirectQueryHello => "direct-query-hello",
            WindowsSettledResultRole::DirectQueryRequest => "direct-query-request",
            WindowsSettledResultRole::DirectQueryReply => "direct-query-reply",
            WindowsSettledResultRole::DirectQueryOutput => "direct-query-output",
            WindowsSettledResultRole::DirectQueryPlan => "direct-query-plan",
            WindowsSettledResultRole::ExportInvocation => "export-invocation",
            WindowsSettledResultRole::JobStatus => "job-status",
            WindowsSettledResultRole::SourceStatus => "source-status",
        };
        let pid = std::process::id();
        let filename = if indexed {
            let ordinal = self
                .query_comparisons
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            format!("{role}-{pid}-{ordinal}.txt")
        } else {
            format!("{role}-{pid}.txt")
        };
        let path = self.reports.join(filename);
        if let Ok(mut file) = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
        {
            let _ = writeln!(file, "{verdict}");
        }
    }
}

pub(super) fn copy_pinned_snapshot(
    directory: &Path,
    pin: &super::super::kotlin_direct_raw::Pin,
    budget: &VerificationBudget,
) -> Result<Vec<u8>, ClientError> {
    let (held_directory, volume, _ancestors) = hold_slot_path(directory, budget)?;
    let (file, size) = open_member(&held_directory.join(pin.filename), volume, false, false)?;
    if size != pin.byte_count {
        return Err(ClientError::UnexpectedMessage);
    }
    let copy = read_small(&file, size, budget)?;
    if sha256_hex(&copy) != pin.sha256 {
        return Err(ClientError::UnexpectedMessage);
    }
    budget.check()?;
    Ok(copy)
}

pub(super) fn copy_pinned_partitions(
    directory: &Path,
    segments: &[crate::v2_receiver::RawSnapshotSegment],
    pin: &super::super::kotlin_direct_raw::Pin,
    budget: &VerificationBudget,
) -> Result<Vec<u8>, ClientError> {
    let (held_directory, volume, _ancestors) = hold_slot_path(directory, budget)?;
    let mut copy = Vec::new();
    for segment in segments {
        budget.check()?;
        if segment.path.parent() != Some(directory) || segment.offset != copy.len() as u64 {
            return Err(ClientError::UnexpectedMessage);
        }
        let name = segment
            .path
            .file_name()
            .ok_or(ClientError::UnexpectedMessage)?;
        let (file, size) = open_member(&held_directory.join(name), volume, false, false)?;
        if size != segment.byte_count || size > pin.byte_count.saturating_sub(copy.len() as u64) {
            return Err(ClientError::UnexpectedMessage);
        }
        let bytes = read_small(&file, size, budget)?;
        if sha256_hex(&bytes) != segment.sha256 {
            return Err(ClientError::UnexpectedMessage);
        }
        copy.extend(bytes);
    }
    if copy.len() as u64 != pin.byte_count || sha256_hex(&copy) != pin.sha256 {
        return Err(ClientError::UnexpectedMessage);
    }
    budget.check()?;
    Ok(copy)
}

fn hold_slot_path(
    root: &Path,
    budget: &VerificationBudget,
) -> Result<(PathBuf, u32, Vec<Held>), ClientError> {
    let mut components = root.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(ClientError::UnexpectedMessage);
    };
    let drive = match prefix.kind() {
        Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => drive,
        _ => return Err(ClientError::UnexpectedMessage),
    };
    if components.next() != Some(Component::RootDir) {
        return Err(ClientError::UnexpectedMessage);
    }
    let drive_root = format!("{}:\\", char::from(drive));
    let mut volume = 0;
    let mut filesystem = String::new();
    if winsafe::GetDriveType(Some(&drive_root)) != co::DRIVE::FIXED
        || winsafe::GetVolumeInformation(
            Some(&drive_root),
            None,
            Some(&mut volume),
            None,
            None,
            Some(&mut filesystem),
        )
        .is_err()
        || filesystem != "NTFS"
    {
        return Err(ClientError::UnexpectedMessage);
    }
    let mut held_root = PathBuf::from(format!("\\\\?\\{drive_root}"));
    let mut handles = Vec::new();
    let mut components = components.peekable();
    while let Some(component) = components.next() {
        budget.check()?;
        let Component::Normal(name) = component else {
            return Err(ClientError::UnexpectedMessage);
        };
        let name = name.to_str().ok_or(ClientError::UnexpectedMessage)?;
        if name.is_empty()
            || name.ends_with([' ', '.'])
            || reserved(name)
            || name
                .chars()
                .any(|ch| ch.is_control() || "\\/:*?\"<>|".contains(ch))
        {
            return Err(ClientError::UnexpectedMessage);
        }
        held_root.push(name);
        handles.push(open_member(&held_root, volume, true, components.peek().is_some())?.0);
    }
    Ok((held_root, volume, handles))
}

fn open_member(
    path: &Path,
    volume: u32,
    directory: bool,
    ancestor: bool,
) -> Result<(Held, u64), ClientError> {
    let path = path.to_str().ok_or(ClientError::UnexpectedMessage)?;
    let flags = if directory {
        co::FILE_FLAG::OPEN_REPARSE_POINT | co::FILE_FLAG::BACKUP_SEMANTICS
    } else {
        co::FILE_FLAG::OPEN_REPARSE_POINT
    };
    let share = if ancestor {
        co::FILE_SHARE::READ | co::FILE_SHARE::WRITE
    } else {
        co::FILE_SHARE::READ
    };
    let (handle, _) = HFILE::CreateFile(
        path,
        co::GENERIC::READ,
        Some(share),
        None,
        co::DISPOSITION::OPEN_EXISTING,
        co::FILE_ATTRIBUTE::NORMAL,
        Some(flags),
        None,
        None,
    )
    .map_err(|_| ClientError::UnexpectedMessage)?;
    let info = handle
        .GetFileInformationByHandle()
        .map_err(|_| ClientError::UnexpectedMessage)?;
    if info.dwVolumeSerialNumber != volume
        || info.dwFileAttributes.has(co::FILE_ATTRIBUTE::REPARSE_POINT)
        || info.dwFileAttributes.has(co::FILE_ATTRIBUTE::DIRECTORY) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok((handle, info.nFileSize()))
}

fn read_small(
    handle: &Held,
    length: u64,
    budget: &VerificationBudget,
) -> Result<Vec<u8>, ClientError> {
    let length = usize::try_from(length).map_err(|_| ClientError::FrameTooLarge)?;
    let mut bytes = vec![0; length];
    let mut remaining = bytes.as_mut_slice();
    while !remaining.is_empty() {
        budget.check()?;
        let limit = remaining.len().min(VERIFY_CHUNK_BYTES);
        let read = read(handle, &mut remaining[..limit])?;
        if read == 0 {
            return Err(ClientError::UnexpectedMessage);
        }
        remaining = &mut remaining[read..];
    }
    Ok(bytes)
}

fn digest(
    handle: &Held,
    mut length: u64,
    budget: &VerificationBudget,
) -> Result<String, ClientError> {
    let mut sha = Sha256::new();
    let mut buffer = vec![0; VERIFY_CHUNK_BYTES];
    while length != 0 {
        budget.check()?;
        let limit = length.min(buffer.len() as u64) as usize;
        let count = read(handle, &mut buffer[..limit])?;
        if count == 0 {
            return Err(ClientError::UnexpectedMessage);
        }
        sha.update(&buffer[..count]);
        length -= count as u64;
    }
    budget.check()?;
    Ok(format!("{:x}", sha.finalize()))
}

fn read(handle: &Held, buffer: &mut [u8]) -> Result<usize, ClientError> {
    handle
        .ReadFile(buffer)
        .map(|count| count as usize)
        .map_err(|_| ClientError::UnexpectedMessage)
}
