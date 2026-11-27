from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import credential_upgrade_rehearsal as shared
import linux_credential_upgrade as linux


TARGET = "aarch64-unknown-linux-gnu"
ITEM_PATH = "/org/freedesktop/secrets/collection/login/i1"
KERNEL_CACHE = linux.KernelCache


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


class LinuxRehearsalTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.packages, self.release_inputs, self.archive_pins = [], [], []
        for label, version, pin in (("old", "0.1.0-alpha.5", "1" * 64), ("candidate", "0.1.0-alpha.7", "2" * 64)):
            slot = self.root / label
            slot.mkdir()
            executable = slot / "healthmd"
            executable.write_text(label)
            companion = slot / "healthmd-mcp"
            companion.write_text(label)
            sums, bundle = slot / "sha256.sum", slot / "bundle.json"
            sums.write_text(f"{pin}  healthmd-cli-{TARGET}.tar.xz\n")
            bundle.write_text("synthetic bundle")
            files = {"healthmd": executable, "healthmd-mcp": companion}
            self.packages.append((files, {role: {"sha256": digest(path)} for role, path in files.items()}))
            self.release_inputs.append((version, str(sums), str(bundle)))
            self.archive_pins.append(pin)
        self.has_item = False
        self.cached = False
        self.events = []
        self.sigstore_exit = 0
        self.cache = Mock()
        self.cache.clear.side_effect = self.clear_cache
        self.cache.require_absent.side_effect = self.require_empty_cache
        patches = (
            patch.object(linux.platform, "machine", return_value="aarch64"),
            patch.object(linux, "session_environment", return_value={"DBUS_SESSION_BUS_ADDRESS": "unix:path=/guest/socket"}),
            patch.object(linux.shutil, "which", side_effect=lambda name, **_: name),
            patch.object(linux, "KernelCache", return_value=self.cache),
            patch.object(linux, "run", side_effect=self.run_tool),
            patch.object(shared, "run", side_effect=self.run_cli),
            patch.object(shared, "check_companion"),
        )
        for mock in patches:
            mock.start()
            self.addCleanup(mock.stop)

    def run_tool(self, environment, directory, tool, *args, input_data=None):
        self.assertEqual(directory, self.root)
        self.assertEqual(environment["DBUS_SESSION_BUS_ADDRESS"], "unix:path=/guest/socket")
        if tool == "cosign":
            self.events.append("signature")
            label = args[-1].parent.parent.name
            signed = self.release_inputs[0 if label == "old" else 1]
            version, sums, bundle = signed
            self.assertIn(f"cli-release.yml@refs/tags/healthmd-cli/v{version}", args[4])
            self.assertEqual(args[6], "https://token.actions.githubusercontent.com")
            self.assertEqual(digest(args[2]), digest(Path(bundle)))
            self.assertEqual(digest(args[-1]), digest(Path(sums)))
            return subprocess.CompletedProcess(args, self.sigstore_exit, b"", b"")
        if tool == "secret-tool":
            self.assertEqual(args[:2], ("store", "--label=Health.md synthetic QA"))
            self.assertEqual(dict(zip(args[2::2], args[3::2])), linux.ITEM)
            self.assertNotIn(shared.OWNER, repr(args))
            self.assertEqual(json.loads(input_data)["ownerInstallationID"], shared.OWNER)
            self.assertFalse(self.has_item)
            self.has_item = True
            self.events.append("seed")
            return subprocess.CompletedProcess(args, 0, b"", b"")
        self.assertEqual(tool, "gdbus")
        if args[7] == "org.freedesktop.Secret.Service.SearchItems":
            self.assertEqual(json.loads(args[8]), linux.NAMESPACE)
            output = f"([objectpath '{ITEM_PATH}'], @ao [])".encode() if self.has_item else b"(@ao [], @ao [])"
        else:
            self.assertEqual((args[5], args[7]), (ITEM_PATH, "org.freedesktop.Secret.Item.Delete"))
            self.assertTrue(self.has_item)
            self.assertFalse(self.cached)
            self.has_item = False
            self.events.append("delete")
            output = b"(objectpath '/',)"
        return subprocess.CompletedProcess(args, 0, output, b"")

    def run_cli(self, environment, directory, executable, *args):
        self.assertFalse(self.cached)
        self.assertEqual((executable, args), (self.root / "healthmd", ("direct", "devices")))
        self.assertEqual(environment["HEALTHMD_CLI_DATA_DIR"], str(self.root / "state"))
        self.events.append((executable.read_text(), self.has_item))
        self.cached = self.has_item
        devices = [{"installation_id": shared.PEER, "name": "Signing Fixture", "platform": "ios",
                    "paired_at": shared.STAMP, "last_connected_at": shared.STAMP}] if self.has_item else []
        output = {"schema": "healthmd.direct_devices", "schema_version": 1,
                  "installation_id": shared.OWNER, "devices": devices}
        return subprocess.CompletedProcess(args, 0, json.dumps(output).encode(), b"")

    def clear_cache(self):
        self.cached = False

    def require_empty_cache(self):
        self.assertFalse(self.cached)

    def rehearse(self):
        return linux.rehearse(TARGET, ("501", "/guest/socket"), self.release_inputs, self.archive_pins,
                              self.root, self.packages, digest)

    def test_same_path_round_trip_with_cold_secret_service_reads(self):
        result = self.rehearse()
        self.assertEqual(self.events, ["signature", "signature", ("old", False), "seed", ("old", True),
                                       ("candidate", True), ("old", True), "delete", ("old", False)])
        self.assertEqual(self.cache.clear.call_count, 4)
        self.assertEqual(result["credential_scope"], "private_secret_service")
        self.assertEqual(result["sigstore"]["old"]["version"], "0.1.0-alpha.5")

    def test_crossed_pin_and_bad_signatures_precede_credentials(self):
        self.archive_pins[0] = "3" * 64
        with self.assertRaisesRegex(ValueError, "uniquely bind its archive pin"):
            self.rehearse()
        linux.KernelCache.assert_not_called()
        self.assertEqual(self.events, [])

    def test_failed_sigstore_precedes_credentials(self):
        self.sigstore_exit = 1
        with self.assertRaisesRegex(ValueError, "release checksum signature failed"):
            self.rehearse()
        linux.KernelCache.assert_not_called()
        self.assertEqual(self.events, ["signature"])

    def test_existing_secret_is_preserved(self):
        self.has_item = True
        with self.assertRaisesRegex(ValueError, "slot is already occupied"):
            self.rehearse()
        self.assertTrue(self.has_item)
        self.assertEqual(self.events, ["signature", "signature"])

    def test_locked_match_counts_as_existing_and_malformed_variant_fails(self):
        store = linux.SecretService({}, self.root, "gdbus", "secret-tool", self.cache)
        with patch.object(store, "call", return_value=f"(@ao [], [objectpath '{ITEM_PATH}'])".encode()):
            with self.assertRaisesRegex(ValueError, "slot is already occupied"):
                store.require_absent()
        with patch.object(store, "call", return_value=b"([], [objectpath '/foreign'])"):
            with self.assertRaisesRegex(ValueError, "unexpected Secret Service item path"):
                store.require_absent()

    def test_kernel_clear_is_limited_to_the_exact_description_and_serial(self):
        cache = KERNEL_CACHE.__new__(KERNEL_CACHE)
        cache.search = Mock(side_effect=(123, -1))
        cache.invalidate = Mock(return_value=0)
        errors = SimpleNamespace(ENOKEY=126, EKEYREVOKED=128, EKEYEXPIRED=127)
        with patch.object(linux, "errno", errors), patch.object(linux.ctypes, "get_errno", return_value=126):
            cache.clear()
        cache.search.assert_called_with(-3, b"user", b"keyring-rs:trust-state-v1@com.codybontecou.obsidianhealth.direct-cli-trust", 0)
        cache.invalidate.assert_called_once_with(123)


if __name__ == "__main__":
    unittest.main()
