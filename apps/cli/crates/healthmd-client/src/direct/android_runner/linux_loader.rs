//! System loader objects for the supported GNU/Linux Node distributions.

use std::{
    fs,
    os::unix::fs::MetadataExt as _,
    path::{Component, Path},
};

/// The dynamic linker reports this kernel mapping as a name, with no filesystem object.
pub(super) fn is_kernel_object(path: &Path) -> bool {
    path.as_os_str() == "linux-vdso.so.1"
}

fn system_directory(path: &Path) -> bool {
    let directories = ["/lib", "/lib64", "/usr/lib", "/usr/lib64"];
    let multiarch = match std::env::consts::ARCH {
        "aarch64" => "aarch64-linux-gnu",
        "x86_64" => "x86_64-linux-gnu",
        _ => return false,
    };
    directories.iter().any(|root| {
        path == Path::new(root)
            || (path.file_name().is_some_and(|name| name == multiarch)
                && path.parent() == Some(Path::new(root)))
    })
}

/// Trust only objects reported through the root-owned OS library directories.
/// Check both the reported path and its target to support merged-/usr without trusting writable aliases.
pub(super) fn is_system_library(path: &Path) -> bool {
    let Some(directory) = path.parent() else {
        return false;
    };
    if !system_directory(directory)
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return false;
    }
    let safe = |metadata: &fs::Metadata| metadata.uid() == 0 && metadata.mode() & 0o022 == 0;
    let root_alias = |path: &Path| {
        fs::symlink_metadata(path).is_ok_and(|metadata| {
            if metadata.is_symlink() {
                metadata.uid() == 0
            } else {
                safe(&metadata)
            }
        })
    };
    if !path.ancestors().all(root_alias) {
        return false;
    }
    let Ok(target) = fs::canonicalize(path) else {
        return false;
    };
    let Some(parent) = target.parent() else {
        return false;
    };
    system_directory(parent)
        && fs::symlink_metadata(&target).is_ok_and(|metadata| metadata.is_file() && safe(&metadata))
        && parent.ancestors().all(|directory| {
            fs::symlink_metadata(directory)
                .is_ok_and(|metadata| metadata.is_dir() && safe(&metadata))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loader_trust_is_limited_to_the_native_system_library_directories() {
        assert!(system_directory(Path::new("/usr/lib")));
        assert!(system_directory(Path::new("/lib64")));
        assert!(!system_directory(Path::new("/usr/local/lib")));
        assert!(!system_directory(Path::new("/tmp/usr/lib")));
        assert!(!system_directory(Path::new("/usr/lib/another-component")));
        assert!(!is_system_library(Path::new("/usr/lib/../lib/nonexistent")));
        assert!(is_kernel_object(Path::new("linux-vdso.so.1")));
        assert!(!is_kernel_object(Path::new("/tmp/linux-vdso.so.1")));

        let node = fs::canonicalize(std::env::current_exe().unwrap()).unwrap();
        let kernel = Path::new("linux-vdso.so.1").to_owned();
        let report = super::super::loaded_runtime_libraries;
        assert!(report(&node, vec![kernel.clone()]).is_err());
        assert!(
            report(&node, vec![node.clone(), kernel])
                .unwrap()
                .is_empty()
        );
        let root = tempfile::tempdir().unwrap();
        let alias = root.path().join("untrusted.so");
        std::os::unix::fs::symlink(&node, &alias).unwrap();
        // An alias controlled by the user cannot be claimed as the pinned executable.
        assert_eq!(
            report(&node, vec![alias])
                .unwrap()
                .into_iter()
                .collect::<Vec<_>>(),
            vec![node]
        );
    }
}
