#!/usr/bin/env python3
"""Regression checks for a private preview install and rollback."""

from hashlib import sha256
import importlib.util
from argparse import Namespace
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import stat
import struct
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from windows_preview_install import InstalledPreview, PACKAGER as WINDOWS_PACKAGER, ROLE_PATHS, safe_entry

SCRIPT = Path(__file__).with_name("install-typescript-preview.py")
spec = importlib.util.spec_from_file_location("preview_install", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
upgrade_spec = importlib.util.spec_from_file_location(
    "preview_upgrade", SCRIPT.with_name("qualify-typescript-preview-upgrade.py")
)
upgrade = importlib.util.module_from_spec(upgrade_spec)
upgrade_spec.loader.exec_module(upgrade)
launcher_spec = importlib.util.spec_from_file_location(
    "preview_launcher_qualification", SCRIPT.with_name("qualify-typescript-preview-launchers.py")
)
launcher_qualification = importlib.util.module_from_spec(launcher_spec)
launcher_spec.loader.exec_module(launcher_qualification)
agent_data_spec = importlib.util.spec_from_file_location(
    "preview_agent_data", SCRIPT.with_name("launch-typescript-preview-agent-data.py")
)
agent_data = importlib.util.module_from_spec(agent_data_spec)
agent_data_spec.loader.exec_module(agent_data)
TARGET = "aarch64-apple-darwin"


def bundle(path, version, *, agent_data_entry=None):
    files = {
        "runtime/node": (0o755, struct.pack("<8I", 0xFEEDFACF, 0x0100000C, 0, 2, 0, 0, 0, 0)),
        "preview/package.json": (0o644, json.dumps({"name": "@healthmd/typescript-preview", "type": "module",
                                                    "private": True, "bin": module.ROLES, "version": version}).encode()),
        "licenses/node.LICENSE": (0o644, b"fixture runtime license"),
        "licenses/healthmd.LICENSE": (0o644, b"fixture preview license"),
    }
    for role, entry in module.ROLES.items():
        files[f"bin/{role}"] = (0o755, module.PACKAGER["launcher"](entry, False))
        files[f"preview/{entry}"] = (0o644, b"#!/usr/bin/env node\n")
    if agent_data_entry is not None:
        files[agent_data_entry] = (0o644, b"process.exitCode = 0;\n")
    manifest = {
        "schema": "healthmd.desktop_preview/v1", "target": TARGET, "version": version, "roles": module.ROLES,
        "preview_archive_sha256": "1" * 64,
        "runtime": {"version": module.PACKAGER["NODE_VERSION"],
                    "archive_sha256": module.PACKAGER["RUNTIMES"][TARGET][2]},
        "files": {name: {"mode": mode, "bytes": len(raw), "sha256": sha256(raw).hexdigest()}
                  for name, (mode, raw) in files.items()},
    }
    files["manifest.json"] = (0o644, json.dumps(manifest).encode())
    module.PACKAGER["write_distribution"](path, files, False)
    return sha256(path.read_bytes()).hexdigest()


def change_retained_payload(slot, identity):
    payload = b"changed retained license"
    member = "licenses/node.LICENSE"
    manifest_path = slot / "manifest.json"
    manifest = json.loads(manifest_path.read_bytes())
    manifest["files"][member].update(bytes=len(payload), sha256=sha256(payload).hexdigest())
    raw = json.dumps(manifest).encode()
    binding = f"{identity}\n{sha256(raw).hexdigest()}\n".encode()
    for path, data in ((slot / member, payload), (manifest_path, raw), (slot / ".archive", binding)):
        path.chmod(0o644)
        path.write_bytes(data)
        path.chmod(0o444)


class PreviewInstallTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        host = patch.object(module, "host_target", return_value=TARGET)
        self.addCleanup(host.stop)
        host.start()
        self.prefix = self.root / "preview"
        self.old, self.new = self.root / "old.tar.gz", self.root / "new.tar.gz"
        self.old_id = bundle(self.old, "0.0.1")
        self.new_id = bundle(self.new, "0.0.2")

    def test_switch_and_retry_preserve_both_role_links_and_previous_slots(self):
        module.install(self.prefix, self.old, self.old_id)
        manifest = self.prefix / "versions" / self.old_id / "manifest.json"
        verified_manifest_sha256 = sha256(manifest.read_bytes()).hexdigest()
        before = {role: (self.prefix / "bin" / role).lstat().st_ino for role in module.ROLES}
        module.install(self.prefix, self.new, self.new_id)
        module.install(self.prefix, self.new, self.new_id)
        self.assertEqual(module.active_slot(self.prefix), self.new_id)
        self.assertEqual(module.activate(self.prefix, self.old_id, manifest_sha256=verified_manifest_sha256), "0.0.1")
        self.assertEqual(module.active_slot(self.prefix), self.old_id)
        self.assertEqual(set(os.listdir(self.prefix / "versions")), {self.old_id, self.new_id})
        self.assertEqual({role: (self.prefix / "bin" / role).lstat().st_ino for role in module.ROLES}, before)

    def test_guarded_concurrent_install_and_rollback_require_current_selection(self):
        with self.assertRaisesRegex(ValueError, "active preview slot differs"):
            module.install(self.prefix, self.new, self.new_id, if_current_sha256=self.old_id)
        self.assertFalse(self.prefix.exists())
        module.install(self.prefix, self.old, self.old_id)
        old_manifest = self.prefix / "versions" / self.old_id / "manifest.json"
        old_pin = sha256(old_manifest.read_bytes()).hexdigest()
        other = self.root / "other.tar.gz"
        other_id = bundle(other, "0.0.3")

        def attempt(candidate):
            archive, identity = candidate
            with module.lock_installation(self.prefix):
                try:
                    module.install(self.prefix, archive, identity, if_current_sha256=self.old_id)
                except ValueError as error:
                    self.assertIn("active preview slot differs", str(error))
                    return None
                return identity

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(attempt, ((self.new, self.new_id), (other, other_id))))
        winner, = (result for result in outcomes if result is not None)
        self.assertEqual(module.active_slot(self.prefix), winner)
        self.assertEqual({slot.name for slot in (self.prefix / "versions").iterdir()}, {self.old_id, winner})
        with self.assertRaisesRegex(ValueError, "active preview slot differs"):
            module.activate(self.prefix, self.old_id, manifest_sha256=old_pin, if_current_sha256=self.old_id)
        self.assertEqual(module.active_slot(self.prefix), winner)
        module.activate(self.prefix, self.old_id, manifest_sha256=old_pin, if_current_sha256=winner)
        self.assertEqual(module.active_slot(self.prefix), self.old_id)

    def test_private_agent_data_role_requires_active_archive_manifest_and_payload(self):
        entry = "preview/dist/desktop/internal/" + agent_data.ENTRIES["database"]
        candidate = self.root / "candidate.tar.gz"
        identity = bundle(candidate, "0.0.3", agent_data_entry=entry)
        module.install(self.prefix, self.old, self.old_id)
        old_slot = self.prefix / "versions" / self.old_id
        old_manifest = sha256((old_slot / "manifest.json").read_bytes()).hexdigest()
        module.install(self.prefix, candidate, identity)
        slot = self.prefix / "versions" / identity
        manifest = sha256((slot / "manifest.json").read_bytes()).hexdigest()
        namespace = agent_data.INSTALLER["verify_slot"].__globals__
        with patch.dict(namespace, host_target=lambda: TARGET):
            self.assertEqual(agent_data.pinned_entry(self.prefix, identity, manifest, "database"), (slot, slot / entry))
            with self.assertRaisesRegex(ValueError, "unavailable"):
                agent_data.pinned_entry(self.prefix, identity, manifest, "directory")
            with self.assertRaisesRegex(ValueError, "manifest differs"):
                agent_data.pinned_entry(self.prefix, identity, "0" * 64, "database")
            change_retained_payload(slot, identity)
            with self.assertRaisesRegex(ValueError, "manifest differs"):
                agent_data.pinned_entry(self.prefix, identity, manifest, "database")
            module.activate(self.prefix, self.old_id, manifest_sha256=old_manifest)
            with self.assertRaisesRegex(ValueError, "unavailable"):
                agent_data.pinned_entry(self.prefix, identity, manifest, "database")

    def test_corrupt_retained_slot_cannot_replace_the_current_selection(self):
        module.install(self.prefix, self.old, self.old_id)
        module.install(self.prefix, self.new, self.new_id)
        slot = self.prefix / "versions" / self.old_id
        manifest_sha256 = sha256((slot / "manifest.json").read_bytes()).hexdigest()
        file = slot / "licenses/node.LICENSE"
        file.chmod(0o644)
        file.write_bytes(b"X" * file.stat().st_size)
        file.chmod(0o444)
        with self.assertRaisesRegex(ValueError, "did not match"):
            module.activate(self.prefix, self.old_id, manifest_sha256=manifest_sha256)
        self.assertEqual(module.active_slot(self.prefix), self.new_id)

    def test_reinstall_refuses_a_self_consistent_slot_with_changed_payload(self):
        module.install(self.prefix, self.old, self.old_id)
        module.install(self.prefix, self.new, self.new_id)
        slot = self.prefix / "versions" / self.old_id
        verified_manifest_sha256 = sha256((slot / "manifest.json").read_bytes()).hexdigest()
        change_retained_payload(slot, self.old_id)
        with self.assertRaisesRegex(ValueError, "differs from the pinned archive"):
            module.install(self.prefix, self.old, self.old_id)
        with self.assertRaisesRegex(ValueError, "differs from the pinned archive"):
            module.activate(self.prefix, self.old_id, manifest_sha256=verified_manifest_sha256)
        self.assertEqual(module.active_slot(self.prefix), self.new_id)

    def test_interrupted_publication_does_not_select_or_leave_a_partial_slot(self):
        module.install(self.prefix, self.old, self.old_id)
        with patch.object(module, "write_file", side_effect=OSError("fixture write interruption")):
            with self.assertRaisesRegex(OSError, "interruption"):
                module.install(self.prefix, self.new, self.new_id)
        self.assertEqual(module.active_slot(self.prefix), self.old_id)
        self.assertEqual(os.listdir(self.prefix / "versions"), [self.old_id])
        self.assertEqual(module.install(self.prefix, self.new, self.new_id), "0.0.2")

    def test_upgrade_staging_stays_outside_the_retained_inventory(self):
        module.install(self.prefix, self.old, self.old_id)
        versions = self.prefix / "versions"
        partial = self.prefix / ".slot-interrupted"
        partial.mkdir()
        (partial / "manifest.json").write_bytes(b"interrupted manifest")
        write = module.write_slot

        def check_staging(path, *args):
            self.assertEqual(path.parent, self.prefix)
            self.assertEqual(os.listdir(versions), [self.old_id])
            write(path, *args)

        with patch.object(module, "write_slot", side_effect=check_staging):
            self.assertEqual(module.install(self.prefix, self.new, self.new_id, if_current_sha256=self.old_id), "0.0.2")
        self.assertEqual({path.name for path in versions.iterdir()}, {self.old_id, self.new_id})
        self.assertEqual((partial / "manifest.json").read_bytes(), b"interrupted manifest")

    def test_retry_flushes_an_exact_but_unconfirmed_first_prefix(self):
        sync = module.sync_directory

        def interrupt_at_parent(path):
            if path == self.prefix.parent:
                raise OSError("fixture prefix flush interruption")
            sync(path)

        with patch.object(module, "sync_directory", side_effect=interrupt_at_parent):
            with self.assertRaisesRegex(OSError, "prefix flush interruption"):
                module.install(self.prefix, self.old, self.old_id)
            links = {role: (self.prefix / "bin" / role).lstat().st_ino for role in module.ROLES}
            with self.assertRaisesRegex(OSError, "prefix flush interruption"):
                module.install(self.prefix, self.old, self.old_id, if_current_sha256=self.old_id)
        self.assertEqual(module.install(self.prefix, self.old, self.old_id, if_current_sha256=self.old_id), "0.0.1")
        self.assertEqual({role: (self.prefix / "bin" / role).lstat().st_ino for role in module.ROLES}, links)

    def test_retry_flushes_a_renamed_candidate_slot_before_switching(self):
        module.install(self.prefix, self.old, self.old_id)
        versions = self.prefix / "versions"
        sync = module.sync_directory

        def interrupt_at_versions(path):
            if path == versions:
                self.assertEqual(module.active_slot(self.prefix), self.old_id)
                raise OSError("fixture slot flush interruption")
            sync(path)

        with patch.object(module, "sync_directory", side_effect=interrupt_at_versions):
            for _ in range(2):
                with self.assertRaisesRegex(OSError, "slot flush interruption"):
                    module.install(self.prefix, self.new, self.new_id, if_current_sha256=self.old_id)
                self.assertEqual(module.active_slot(self.prefix), self.old_id)
                self.assertTrue((versions / self.new_id / "manifest.json").is_file())
        self.assertEqual(module.install(self.prefix, self.new, self.new_id, if_current_sha256=self.old_id), "0.0.2")
        self.assertEqual(module.active_slot(self.prefix), self.new_id)

    def test_corrupt_staged_bytes_never_publish_and_retry_succeeds(self):
        write = module.write_file

        def write_with_corruption(path, data, mode):
            if path.name == "node.LICENSE":
                data = bytes([data[0] ^ 1]) + data[1:]
            write(path, data, mode)

        with patch.object(module, "write_file", side_effect=write_with_corruption):
            with self.assertRaisesRegex(ValueError, "did not match the manifest"):
                module.install(self.prefix, self.old, self.old_id)
        self.assertFalse(self.prefix.exists())

        module.install(self.prefix, self.old, self.old_id)
        with patch.object(module, "write_file", side_effect=write_with_corruption):
            with self.assertRaisesRegex(ValueError, "did not match the manifest"):
                module.install(self.prefix, self.new, self.new_id, if_current_sha256=self.old_id)
        self.assertEqual(module.active_slot(self.prefix), self.old_id)
        self.assertEqual(os.listdir(self.prefix / "versions"), [self.old_id])
        self.assertEqual(module.install(self.prefix, self.new, self.new_id, if_current_sha256=self.old_id), "0.0.2")

    def test_first_install_refuses_staged_selector_for_wrong_archive(self):
        symlink = Path.symlink_to

        def wrong_selector(path, target):
            symlink(path, f"versions/{self.new_id}" if path.name == "current" else target)

        with patch.object(Path, "symlink_to", autospec=True, side_effect=wrong_selector):
            with self.assertRaisesRegex(ValueError, "active preview slot differs"):
                module.install(self.prefix, self.old, self.old_id)
        self.assertFalse(self.prefix.exists())

    def test_wrong_digest_and_unowned_layout_preserve_existing_files(self):
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            module.install(self.prefix, self.new, self.old_id)
        self.assertFalse(self.prefix.exists())
        self.prefix.mkdir()
        marker = self.prefix / "unrelated"
        marker.write_text("preserved")
        with self.assertRaises(OSError):
            module.install(self.prefix, self.new, self.new_id)
        self.assertEqual(marker.read_text(), "preserved")
        self.assertEqual(list(self.prefix.iterdir()), [marker])

    def test_publication_preserves_an_empty_directory_arriving_during_install(self):
        source, destination = self.root / "candidate", self.root / "already-there"
        source.mkdir()
        destination.mkdir()
        before = destination.stat()
        with self.assertRaises(FileExistsError):
            module.publish(source, destination)
        self.assertEqual(destination.stat().st_ino, before.st_ino)
        self.assertTrue(source.is_dir())


class PreviewVerifyTests(unittest.TestCase):
    target = "x86_64-pc-windows-msvc"

    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        node = bytearray(128)
        node[:2] = b"MZ"
        struct.pack_into("<I", node, 60, 64)
        node[64:70] = b"PE\0\0\x64\x86"
        node[88:90] = b"\x0b\x02"
        upstream, preview, output = root / "runtime.zip", root / "preview.tgz", root / "output.zip"
        with ZipFile(upstream, "w") as archive:
            base = "node-v26.13.0-win-x64"
            archive.writestr(f"{base}/node.exe", node)
            archive.writestr(f"{base}/LICENSE", b"pinned Node license")
        upstream_digest = sha256(upstream.read_bytes()).hexdigest()
        runtime = patch.dict(module.PACKAGER["RUNTIMES"], {self.target: ("win-x64", "zip", upstream_digest)})
        self.addCleanup(runtime.stop)
        runtime.start()
        windows_runtime = patch.dict(WINDOWS_PACKAGER["RUNTIMES"], {self.target: ("win-x64", "zip", upstream_digest)})
        self.addCleanup(windows_runtime.stop)
        windows_runtime.start()
        package = json.dumps({"name": "@healthmd/typescript-preview", "type": "module",
                              "private": True, "bin": module.ROLES, "version": "0.0.1"}).encode()
        with tarfile.open(preview, "w:gz") as archive:
            for name, data in [("package.json", package), *((entry, b"#!/usr/bin/env node\n")
                                                            for entry in module.ROLES.values())]:
                member = tarfile.TarInfo(f"package/{name}")
                member.size = len(data)
                archive.addfile(member, BytesIO(data))
        preview_digest = sha256(preview.read_bytes()).hexdigest()
        module.PACKAGER["package"](self.target, upstream, preview, preview_digest, output)
        self.args = Namespace(target=self.target, archive=output, sha256=sha256(output.read_bytes()).hexdigest(),
                              node_archive=upstream, preview_archive=preview, preview_sha256=preview_digest,
                              windows_launcher=None, windows_launcher_sha256=None,
                              windows_dispatcher=None, windows_dispatcher_sha256=None,
                              windows_oauth_launcher=None, windows_oauth_launcher_sha256=None,
                              windows_export_launcher=None, windows_export_launcher_sha256=None)

    def test_verifies_pinned_windows_archive_without_a_windows_installation(self):
        report = module.verify_archive(self.args)
        self.assertEqual(report["archive_sha256"], self.args.sha256)
        self.assertEqual(report["target"], self.target)
        self.assertEqual(report["members"], 8)

    def test_launcher_qualification_requires_exact_pins_for_both_protected_helpers(self):
        args = self.args
        root = args.archive.parent
        with ZipFile(args.node_archive) as node:
            image = node.read("node-v26.13.0-win-x64/node.exe")
        binaries = {}
        pins = {}
        for role in ("launcher", "dispatcher", "oauth-launcher", "export-launcher"):
            data = image + role.encode()
            path = root / f"{role}.exe"
            path.write_bytes(data)
            binaries[role] = data
            pins[role] = [f"--windows-{role}", str(path), f"--windows-{role}-sha256", sha256(data).hexdigest()]
        preview = root / "helpers.tgz"
        with tarfile.open(args.preview_archive) as original, tarfile.open(preview, "w:gz") as package:
            for member in original:
                package.addfile(member, original.extractfile(member))
            for entry in (module.WINDOWS_OAUTH_ENTRY, module.WINDOWS_EXPORT_ENTRY):
                member = tarfile.TarInfo(f"package/{entry}")
                package.addfile(member)
        archive = root / "helpers.zip"
        module.PACKAGER["package"](
            self.target, args.node_archive, preview, sha256(preview.read_bytes()).hexdigest(),
            archive, *binaries.values(),
        )
        command = ["qualify-typescript-preview-launchers.py", str(archive),
                   "--target", self.target, "--sha256", sha256(archive.read_bytes()).hexdigest(),
                   "--schema-sha256", "0" * 64, *pins["launcher"], *pins["dispatcher"]]

        class AdmittedBundle(Exception):
            pass

        with (patch.object(launcher_qualification.platform, "system", return_value="Windows"),
              patch.object(launcher_qualification.platform, "machine", return_value="AMD64"),
              patch.dict(launcher_qualification.PACKAGER["RUNTIMES"], module.PACKAGER["RUNTIMES"]),
              patch.object(launcher_qualification, "isolated_environment", return_value={}),
              patch.object(launcher_qualification, "write_bundle", side_effect=AdmittedBundle) as write,
              patch.object(launcher_qualification.subprocess, "run") as run):
            for role, other in (("oauth-launcher", "export-launcher"), ("export-launcher", "oauth-launcher")):
                crossed = [pins[role][0], pins[other][1], pins[role][2], pins[other][3]]
                for flags, error in (
                    (pins[other], "unexpected preview archive entry"),
                    ([*pins[other], *crossed], "pinned Windows"),
                ):
                    with patch.object(sys, "argv", [*command, *flags]), redirect_stderr(StringIO()) as stderr:
                        with self.assertRaises(SystemExit) as exit_status:
                            launcher_qualification.main()
                    self.assertEqual(exit_status.exception.code, 1)
                    self.assertIn(error, stderr.getvalue())
                    write.assert_not_called()
            with patch.object(sys, "argv", [*command, *pins["oauth-launcher"], *pins["export-launcher"]]):
                with self.assertRaises(AdmittedBundle):
                    launcher_qualification.main()
            write.assert_called_once()
            files = write.call_args.args[1]
            self.assertEqual(files[module.WINDOWS_OAUTH_LAUNCHER], (0o755, binaries["oauth-launcher"]))
            self.assertEqual(files[module.WINDOWS_EXPORT_LAUNCHER], (0o755, binaries["export-launcher"]))
            run.assert_not_called()

    def test_upgrade_checker_requires_an_independent_windows_manifest_pin(self):
        with ZipFile(self.args.archive) as archive:
            manifest = archive.read("manifest.json")
        pins = [str(self.args.archive), self.args.sha256, sha256(manifest).hexdigest()]
        checked = upgrade.pinned_archive(pins, windows=True)
        self.assertEqual(checked["metadata"]["target"], self.target)
        with self.assertRaisesRegex(ValueError, "manifest pin differs"):
            upgrade.pinned_archive([*pins[:2], "0" * 64], windows=True)
        with self.assertRaisesRegex(ValueError, "archive pin differs"):
            upgrade.pinned_archive([pins[0], "0" * 64, pins[2]], windows=True)

    def test_upgrade_checker_requires_windows_inputs_only_on_windows(self):
        path = self.args.archive
        inputs = Namespace(windows_scratch_parent=path.parent, old_windows_launcher=(str(path), "1" * 64),
                           candidate_windows_launcher=(str(path), "2" * 64), windows_dispatcher=(str(path), "3" * 64),
                           old_windows_oauth_launcher=None, candidate_windows_oauth_launcher=(str(path), "4" * 64),
                           old_windows_export_launcher=(str(path), "5" * 64), candidate_windows_export_launcher=None)
        with self.assertRaisesRegex(ValueError, "require a Windows host"):
            upgrade.windows_inputs(inputs, windows=False)
        checked = upgrade.windows_inputs(inputs, windows=True)
        self.assertEqual(checked["parent"], path.parent.resolve())
        self.assertEqual(checked["candidate_launcher"], (path.resolve(), "2" * 64))
        self.assertIsNone(checked["old_oauth"])
        self.assertEqual(checked["candidate_oauth"], (path.resolve(), "4" * 64))
        self.assertEqual(checked["old_export"], (path.resolve(), "5" * 64))
        self.assertIsNone(checked["candidate_export"])
        inputs.windows_dispatcher = None
        with self.assertRaisesRegex(ValueError, "private NTFS parent and three executable pins"):
            upgrade.windows_inputs(inputs, windows=True)

    def test_upgrade_checker_refuses_missing_or_crossed_export_launcher_before_install(self):
        current = {"metadata": {"target": self.target}, "archive": "1" * 64}
        candidate = {"metadata": {"target": self.target, "windows_export_launcher_sha256": "2" * 64},
                     "archive": "3" * 64}
        executable = self.args.archive.resolve()
        parameters = {
            "parent": executable.parent, "dispatcher": (executable, "4" * 64),
            "old_launcher": (executable, "5" * 64), "candidate_launcher": (executable, "5" * 64),
            "old_oauth": None, "candidate_oauth": None, "old_export": None,
        }
        with patch.dict(os.environ, {"SystemRoot": "C:\\Windows"}), patch.object(upgrade.subprocess, "run") as run:
            for helper in (None, (executable, "6" * 64)):
                with self.subTest(helper=helper):
                    with self.assertRaisesRegex(ValueError, "export launcher input differs from the pinned candidate archive"):
                        upgrade.rehearse(current, candidate, b"", {**parameters, "candidate_export": helper})
            run.assert_not_called()

    def test_refuses_a_self_consistent_bundle_with_changed_runtime_bytes(self):
        with ZipFile(self.args.archive) as archive:
            files = {item.filename: (stat.S_IMODE(item.external_attr >> 16), archive.read(item))
                     for item in archive.infolist()}
        manifest = json.loads(files["manifest.json"][1])
        executable = "runtime/node.exe"
        mode, original = files[executable]
        changed = original[:-1] + b"X"
        manifest["files"][executable]["sha256"] = sha256(changed).hexdigest()
        files[executable] = (mode, changed)
        files["manifest.json"] = (0o644, json.dumps(manifest).encode())
        self.args.archive = self.args.archive.with_name("modified.zip")
        module.PACKAGER["write_distribution"](self.args.archive, files, True)
        self.args.sha256 = sha256(self.args.archive.read_bytes()).hexdigest()
        with self.assertRaisesRegex(ValueError, "differs from the pinned Node archive"):
            module.verify_archive(self.args)

    def test_native_windows_roles_both_require_the_exact_launcher_input(self):
        with ZipFile(self.args.node_archive) as runtime:
            launcher = runtime.read("node-v26.13.0-win-x64/node.exe") + b"launcher fixture"
        self.args.archive = self.args.archive.with_name("native.zip")
        module.PACKAGER["package"](self.target, self.args.node_archive, self.args.preview_archive,
                                    self.args.preview_sha256, self.args.archive, launcher)
        self.args.sha256 = sha256(self.args.archive.read_bytes()).hexdigest()
        with ZipFile(self.args.archive) as archive:
            self.assertEqual({name for name in archive.namelist() if name.startswith("bin/")},
                             {f"bin/{role}.exe" for role in module.ROLES})
        with self.assertRaisesRegex(ValueError, "unexpected preview archive entry"):
            module.verify_archive(self.args)
        self.args.windows_launcher = self.args.archive.with_name("launcher.exe")
        self.args.windows_launcher.write_bytes(launcher)
        self.args.windows_launcher_sha256 = sha256(launcher).hexdigest()
        self.assertEqual(module.verify_archive(self.args)["members"], 8)
        changed = launcher + b"X"
        self.args.windows_launcher.write_bytes(changed)
        self.args.windows_launcher_sha256 = sha256(changed).hexdigest()
        with self.assertRaisesRegex(ValueError, "pinned Windows launcher"):
            module.verify_archive(self.args)

    def test_windows_installed_dispatcher_is_independently_pinned(self):
        with ZipFile(self.args.node_archive) as runtime:
            image = runtime.read("node-v26.13.0-win-x64/node.exe")
        launcher = image + b"extract role"
        dispatcher = image + b"installed role"
        self.args.archive = self.args.archive.with_name("installed.zip")
        module.PACKAGER["package"](self.target, self.args.node_archive, self.args.preview_archive, self.args.preview_sha256,
                                    self.args.archive, launcher, dispatcher)
        self.args.sha256 = sha256(self.args.archive.read_bytes()).hexdigest()
        self.args.windows_launcher = self.args.archive.with_name("launcher.exe")
        self.args.windows_launcher.write_bytes(launcher)
        self.args.windows_launcher_sha256 = sha256(launcher).hexdigest()
        with self.assertRaisesRegex(ValueError, "unexpected preview archive entry"):
            module.verify_archive(self.args)
        self.args.windows_dispatcher = self.args.archive.with_name("dispatcher.exe")
        self.args.windows_dispatcher.write_bytes(dispatcher)
        self.args.windows_dispatcher_sha256 = sha256(dispatcher).hexdigest()
        self.assertEqual(module.verify_archive(self.args)["members"], 9)
        different = dispatcher + b"mismatch"
        self.args.windows_dispatcher.write_bytes(different)
        self.args.windows_dispatcher_sha256 = sha256(different).hexdigest()
        with self.assertRaisesRegex(ValueError, "pinned Windows dispatcher"):
            module.verify_archive(self.args)
        self.args.windows_dispatcher.write_bytes(launcher)
        self.args.windows_dispatcher_sha256 = self.args.windows_launcher_sha256
        with self.assertRaisesRegex(ValueError, "installed build variant"):
            module.verify_archive(self.args)

    def test_protected_windows_slot_pins_helper_and_preserves_public_dispatchers(self):
        args = self.args
        with ZipFile(args.node_archive) as node:
            image = node.read("node-v26.13.0-win-x64/node.exe")
        launcher, dispatcher, oauth = (image + label for label in (b"ordinary", b"dispatcher", b"oauth"))
        root = args.archive.parent
        output = root / "protected.zip"
        ordinary = root / "ordinary.zip"
        package = module.PACKAGER["package"]
        package(self.target, args.node_archive, args.preview_archive, args.preview_sha256,
                ordinary, launcher, dispatcher)
        with self.assertRaisesRegex(ValueError, "missing protected OAuth preview entry"):
            package(self.target, args.node_archive, args.preview_archive, args.preview_sha256,
                    output, launcher, dispatcher, oauth)
        protected_preview = root / "protected.tgz"
        with tarfile.open(args.preview_archive) as earlier, tarfile.open(protected_preview, "w:gz") as bundle:
            for member in earlier:
                bundle.addfile(member, earlier.extractfile(member))
            member = tarfile.TarInfo("package/" + module.WINDOWS_OAUTH_ENTRY)
            source = b"console.log('synthetic');\n"
            member.size = len(source)
            bundle.addfile(member, BytesIO(source))
        preview_pin = sha256(protected_preview.read_bytes()).hexdigest()
        with self.assertRaisesRegex(ValueError, "distinct installed-slot executable"):
            package(self.target, args.node_archive, protected_preview, preview_pin,
                    output, launcher, dispatcher, dispatcher)
        package(self.target, args.node_archive, protected_preview, preview_pin,
                output, launcher, dispatcher, oauth)
        archive = output.read_bytes()
        with self.assertRaisesRegex(ValueError, "unexpected preview archive entry"):
            module.checked_archive(archive, self.target, launcher, dispatcher)
        with self.assertRaisesRegex(ValueError, "pinned Windows OAuth launcher"):
            module.checked_archive(archive, self.target, launcher, dispatcher, image + b"wrong helper")
        raw, manifest, files = module.checked_archive(archive, self.target, launcher, dispatcher, oauth)
        self.assertEqual(files[module.WINDOWS_OAUTH_LAUNCHER], (0o755, oauth))
        self.assertEqual(manifest["roles"], module.ROLES)

        prefix = root / "protected installation"
        filesystem = LocalWindowsLayout()
        installed = InstalledPreview(prefix, filesystem, sha256(dispatcher).hexdigest())
        old_pin = sha256(ordinary.read_bytes()).hexdigest()
        protected_pin = sha256(archive).hexdigest()
        manifest_pin = sha256(raw).hexdigest()
        installed.install(ordinary, old_pin, launcher, dispatcher)
        old_manifest_pin = sha256((prefix / "versions" / old_pin / "manifest.json").read_bytes()).hexdigest()
        bin_ids = {name: (prefix / name).stat().st_ino for name in ROLE_PATHS.values()}
        installed.install(output, protected_pin, launcher, dispatcher, oauth)
        installed.activate(old_pin, manifest_sha256=old_manifest_pin)
        with self.assertRaisesRegex(ValueError, "differs from the pinned archive"):
            installed.activate(protected_pin, manifest_sha256=old_manifest_pin)
        self.assertEqual((prefix / "current").read_text().strip(), old_pin)
        installed.activate(protected_pin, manifest_sha256=manifest_pin)
        self.assertEqual((prefix / "current").read_text().strip(), protected_pin)
        self.assertEqual(bin_ids, {name: (prefix / name).stat().st_ino for name in ROLE_PATHS.values()})
        (prefix / "versions" / protected_pin / module.WINDOWS_OAUTH_LAUNCHER).write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "retained Windows OAuth launcher changed"):
            installed.activate(protected_pin, manifest_sha256=manifest_pin)

    def test_refuses_zip_paths_and_link_entries_before_reading_them(self):
        for name, mode in (("preview/dist/../escape.js", stat.S_IFREG | 0o644),
                           ("preview/dist/link.js", stat.S_IFLNK | 0o777)):
            with self.subTest(name=name):
                archive_data = BytesIO(self.args.archive.read_bytes())
                with ZipFile(archive_data, "a") as archive:
                    item = ZipInfo(name)
                    item.create_system = 3
                    item.external_attr = mode << 16
                    archive.writestr(item, b"unexpected", ZIP_DEFLATED)
                with self.assertRaisesRegex(ValueError, "unexpected preview archive entry"):
                    module.checked_archive(archive_data.getvalue(), self.target)

    def test_windows_slot_switch_and_rollback_keep_both_dispatchers_stable(self):
        with ZipFile(self.args.node_archive) as runtime:
            image = runtime.read("node-v26.13.0-win-x64/node.exe")
        dispatcher = image + b"installed dispatcher fixture"
        files = LocalWindowsLayout()
        prefix = self.args.archive.parent / "private installation"
        installed = InstalledPreview(prefix, files, sha256(dispatcher).hexdigest())
        variants = {}
        for name in ("older", "candidate"):
            launcher = image + name.encode()
            output = self.args.archive.parent / f"{name}.zip"
            module.PACKAGER["package"](self.target, self.args.node_archive, self.args.preview_archive,
                                        self.args.preview_sha256, output, launcher, dispatcher)
            variants[name] = (output, sha256(output.read_bytes()).hexdigest(), launcher)
        older, candidate = variants["older"], variants["candidate"]
        installed.install(*older, dispatcher)
        older_manifest = prefix / "versions" / older[1] / "manifest.json"
        older_manifest_sha256 = sha256(older_manifest.read_bytes()).hexdigest()
        links = {path: (prefix / path).stat().st_ino for path in ROLE_PATHS.values()}
        with patch.object(files, "move", side_effect=OSError("synthetic selector interruption")):
            with self.assertRaisesRegex(OSError, "synthetic selector interruption"):
                installed.activate(older[1], manifest_sha256=older_manifest_sha256)
        self.assertEqual((prefix / "current").read_text().strip(), older[1])
        with self.assertRaisesRegex(ValueError, "active preview slot differs"):
            installed.install(*candidate, dispatcher, if_current_sha256=candidate[1])
        self.assertEqual({path.name for path in (prefix / "versions").iterdir()}, {older[1]})

        write_slot = installed.write_slot

        def corrupt_staged_slot(path, identity, raw, entries):
            write_slot(path, identity, raw, entries)
            (path / "licenses/node.LICENSE").write_bytes(b"invalid staged payload")

        with patch.object(installed, "write_slot", side_effect=corrupt_staged_slot):
            with self.assertRaisesRegex(ValueError, "did not match the manifest"):
                installed.install(*candidate, dispatcher, if_current_sha256=older[1])
        self.assertEqual({path.name for path in (prefix / "versions").iterdir()}, {older[1]})
        installed.install(*candidate, dispatcher, if_current_sha256=older[1])
        candidate_slot = prefix / "versions" / candidate[1]
        candidate_manifest_sha256 = sha256((candidate_slot / "manifest.json").read_bytes()).hexdigest()
        self.assertEqual((prefix / "current").read_text().strip(), candidate[1])
        with self.assertRaisesRegex(ValueError, "active preview slot differs"):
            installed.activate(older[1], manifest_sha256=older_manifest_sha256, if_current_sha256=older[1])
        self.assertEqual((prefix / "current").read_text().strip(), candidate[1])
        installed.activate(older[1], manifest_sha256=older_manifest_sha256, if_current_sha256=candidate[1])
        self.assertEqual((prefix / "current").read_text().strip(), older[1])
        self.assertEqual(links, {path: (prefix / path).stat().st_ino for path in ROLE_PATHS.values()})
        self.assertEqual({path.name for path in (prefix / "versions").iterdir()}, {older[1], candidate[1]})
        self.assertEqual(set((prefix / "bin").iterdir()), {prefix / path for path in ROLE_PATHS.values()})
        for path in ROLE_PATHS.values():
            self.assertEqual((prefix / path).read_bytes(), dispatcher)
        corrupted = prefix / "versions" / candidate[1] / "licenses/node.LICENSE"
        corrupted.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "did not match"):
            installed.activate(candidate[1], manifest_sha256=candidate_manifest_sha256)
        self.assertEqual((prefix / "current").read_text().strip(), older[1])
        change_retained_payload(candidate_slot, candidate[1])
        with self.assertRaisesRegex(ValueError, "differs from the pinned archive"):
            installed.install(*candidate, dispatcher)
        with self.assertRaisesRegex(ValueError, "differs from the pinned archive"):
            installed.activate(candidate[1], manifest_sha256=candidate_manifest_sha256)
        self.assertEqual((prefix / "current").read_text().strip(), older[1])

    @unittest.skipIf(os.name == "nt", "simple POSIX symlinks exercise the portable filesystem shape guard")
    def test_windows_slot_guard_refuses_links_even_when_target_is_regular(self):
        root = self.args.archive.parent
        link = root / "alias"
        link.symlink_to(self.args.archive)
        with self.assertRaisesRegex(ValueError, "unexpected preview filesystem entry"):
            safe_entry(link, False)
        link.unlink()
        os.link(self.args.archive, link)
        with self.assertRaisesRegex(ValueError, "unexpected preview filesystem entry"):
            safe_entry(link, False)


class LocalWindowsLayout:
    """Run the layout state machine on the current host without simulating Win32."""

    @staticmethod
    def directory(path):
        safe_entry(path, True)

    @staticmethod
    def read(path, bound):
        if safe_entry(path, False).st_size > bound:
            raise ValueError("fixture member exceeds its size bound")
        return path.read_bytes()

    @staticmethod
    def move(source, destination, replace=False):
        if not replace and os.path.lexists(destination):
            raise FileExistsError(destination)
        os.replace(source, destination)


if __name__ == "__main__":
    unittest.main()
