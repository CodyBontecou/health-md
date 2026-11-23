#!/usr/bin/env python3
"""Regression checks for a private preview install and rollback."""

from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("install-typescript-preview.py")
spec = importlib.util.spec_from_file_location("preview_install", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
TARGET = "aarch64-apple-darwin"


def bundle(path, version):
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
        before = {role: (self.prefix / "bin" / role).lstat().st_ino for role in module.ROLES}
        module.install(self.prefix, self.new, self.new_id)
        module.install(self.prefix, self.new, self.new_id)
        self.assertEqual(module.active_slot(self.prefix), self.new_id)
        self.assertEqual(module.activate(self.prefix, self.old_id), "0.0.1")
        self.assertEqual(module.active_slot(self.prefix), self.old_id)
        self.assertEqual(set(os.listdir(self.prefix / "versions")), {self.old_id, self.new_id})
        self.assertEqual({role: (self.prefix / "bin" / role).lstat().st_ino for role in module.ROLES}, before)

    def test_corrupt_retained_slot_cannot_replace_the_current_selection(self):
        module.install(self.prefix, self.old, self.old_id)
        module.install(self.prefix, self.new, self.new_id)
        file = self.prefix / "versions" / self.old_id / "licenses/node.LICENSE"
        file.chmod(0o644)
        file.write_bytes(b"X" * file.stat().st_size)
        file.chmod(0o444)
        with self.assertRaisesRegex(ValueError, "did not match"):
            module.activate(self.prefix, self.old_id)
        self.assertEqual(module.active_slot(self.prefix), self.new_id)

    def test_interrupted_publication_does_not_select_or_leave_a_partial_slot(self):
        module.install(self.prefix, self.old, self.old_id)
        with patch.object(module, "write_file", side_effect=OSError("fixture write interruption")):
            with self.assertRaisesRegex(OSError, "interruption"):
                module.install(self.prefix, self.new, self.new_id)
        self.assertEqual(module.active_slot(self.prefix), self.old_id)
        self.assertEqual(os.listdir(self.prefix / "versions"), [self.old_id])
        self.assertEqual(module.install(self.prefix, self.new, self.new_id), "0.0.2")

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


if __name__ == "__main__":
    unittest.main()
