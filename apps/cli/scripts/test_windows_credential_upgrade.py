import base64
import ctypes
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import credential_upgrade_rehearsal as shared
import windows_credential_upgrade as windows


SID = "S-1-5-21-1-2-3-1001"
PUBLISHER = "CN=Test Publisher"


class WindowsRehearsalTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.packages = []
        self.signatures = {}
        for label in ("old", "candidate"):
            location = self.root / label
            location.mkdir()
            files, pins = {}, {}
            for role in ("healthmd", "healthmd-mcp"):
                path = location / f"{role}.exe"
                path.write_text(f"{label} {role}")
                files[role] = path
                pins[role] = {"sha256": self.digest(path)}
                self.signatures[f"{label}/{role}"] = {"status": "Valid", "kind": "Authenticode",
                                                     "publisher": PUBLISHER, "signer": "A" * 40,
                                                     "timestamp": "B" * 40}
            self.packages.append((files, pins))
        self.system = self.root / "Windows" / "System32"
        self.ledger = self.root / "ledger.json"
        self.ledger.write_text(json.dumps({"windows": {"status": "qualified", "publisher_subject": PUBLISHER}}))
        self.approval_exit = 0
        self.events = []
        self.seeded = False
        self.store = Mock(require_absent=self.require_absent, seed=self.seed, remove=self.remove)
        patches = (
            patch.object(windows, "LEDGER", self.ledger),
            patch.object(windows.platform, "machine", return_value="AMD64"),
            patch.object(windows, "system_directory", return_value=self.system),
            patch.object(windows, "run", side_effect=self.run_signature),
            patch.object(windows, "CredentialManager", return_value=self.store),
            patch.object(shared, "run", side_effect=self.run_cli),
            patch.object(shared, "check_companion"),
        )
        for mock in patches:
            mock.start()
            self.addCleanup(mock.stop)

    def digest(self, path):
        return sha256(path.read_bytes()).hexdigest()

    def run_signature(self, environment, directory, binary, *argv):
        self.assertEqual(directory, self.root)
        self.assertEqual(binary, self.system / "WindowsPowerShell" / "v1.0" / "powershell.exe")
        self.assertEqual(environment["HEALTHMD_PROBE_SID"], SID)
        self.assertEqual(set(json.loads(environment["HEALTHMD_PROBE_EXECUTABLES"])),
                         {f"{label}/{role}" for label in ("old", "candidate") for role in ("healthmd", "healthmd-mcp")})
        self.assertEqual(argv[:-1], ("-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand"))
        self.assertEqual(base64.b64decode(argv[-1]).decode("utf-16-le"), windows.SIGNATURE_PROBE)
        self.events.append("verify signatures")
        return subprocess.CompletedProcess(argv, self.approval_exit, json.dumps(self.signatures).encode(), b"")

    def run_cli(self, environment, directory, binary, *argv):
        self.assertEqual(directory, self.root)
        self.assertNotIn("HEALTHMD_PROBE_EXECUTABLES", environment)
        self.assertEqual(environment["HEALTHMD_CLI_DATA_DIR"], str(self.root / "state"))
        self.assertEqual((binary, argv), (self.root / "healthmd.exe", ("direct", "devices")))
        self.events.append((binary.read_text(), self.seeded))
        devices = [{"installation_id": shared.PEER, "name": "Signing Fixture", "platform": "ios",
                    "paired_at": shared.STAMP, "last_connected_at": shared.STAMP}] if self.seeded else []
        output = {"schema": "healthmd.direct_devices", "schema_version": 1,
                  "installation_id": shared.OWNER, "devices": devices}
        return subprocess.CompletedProcess(argv, 0, json.dumps(output).encode(), b"")

    def require_absent(self):
        self.events.append("check empty")
        self.assertFalse(self.seeded)

    def seed(self, executable, truth):
        self.assertEqual(executable.read_text(), "old healthmd")
        self.assertEqual(json.loads(truth)["ownerInstallationID"], shared.OWNER)
        self.seeded = True
        self.events.append("seed")

    def remove(self):
        self.seeded = False
        self.events.append("remove")

    def rehearse(self):
        return windows.rehearse(SID, self.root, self.packages, self.digest)

    def test_verified_round_trip_uses_same_executable_and_one_logon_item(self):
        result = self.rehearse()
        self.assertEqual(self.events, ["verify signatures", "check empty", ("old healthmd", False), "seed",
                         ("old healthmd", True), ("candidate healthmd", True), ("old healthmd", True),
                         "remove", "check empty", ("old healthmd", False)])
        self.assertEqual(result["credential_scope"], "logon_session")
        self.assertEqual(shared.check_companion.call_count, 5)
        self.assertTrue(all(call.args[2] == self.root / "healthmd-mcp.exe"
                            for call in shared.check_companion.call_args_list))
        self.assertEqual(result["authenticode"]["old/healthmd"]["timestamp_thumbprint"], "B" * 40)

    def test_unqualified_publisher_fails_before_platform_calls(self):
        self.ledger.write_text(windows.LEDGER.read_text().replace(PUBLISHER, ""))
        with self.assertRaisesRegex(ValueError, "publisher identity is pending"):
            self.rehearse()
        windows.system_directory.assert_not_called()
        windows.CredentialManager.assert_not_called()

    def test_wrong_sid_fails_before_opening_credentials(self):
        self.approval_exit = 2
        with self.assertRaisesRegex(ValueError, "specified non-elevated disposable Windows user SID"):
            self.rehearse()
        windows.CredentialManager.assert_not_called()

    def test_crossed_publisher_catalog_or_missing_timestamp_fails_before_credentials(self):
        signature = self.signatures["candidate/healthmd-mcp"]
        for key, invalid in (("publisher", "CN=Different"), ("kind", "Catalog"), ("timestamp", None)):
            with self.subTest(field=key), patch.dict(signature, {key: invalid}):
                with self.assertRaisesRegex(ValueError, "invalid timestamped Authenticode signature"):
                    self.rehearse()
                windows.CredentialManager.assert_not_called()


class CredentialLayoutTests(unittest.TestCase):
    def test_utf16le_without_nul_in_win64_credential_blob(self):
        self.assertEqual(ctypes.sizeof(windows.Credential), 80)
        self.assertEqual(windows.Credential.blob.offset, 40)
        manager = windows.CredentialManager.__new__(windows.CredentialManager)
        manager.require_absent = Mock()

        def write(pointer, flags):
            value = ctypes.cast(pointer, ctypes.POINTER(windows.Credential)).contents
            self.assertEqual(flags, 0)
            self.assertEqual(value.target, "trust-state-v1.com.codybontecou.obsidianhealth.direct-cli-trust")
            self.assertEqual((value.type, value.persist, value.username), (1, 1, "trust-state-v1"))
            self.assertEqual(ctypes.string_at(value.blob, value.blob_size), "fixture 🐍".encode("utf-16-le"))
            return 1

        manager.write = write
        manager.seed(None, "fixture 🐍")
        manager.require_absent.assert_called_once()

    def test_frees_existing_slot_without_inspecting_it_and_refuses_unexpected_errors(self):
        manager = windows.CredentialManager.__new__(windows.CredentialManager)
        manager.read = Mock(return_value=1)
        manager.free = Mock()
        with self.assertRaisesRegex(ValueError, "already occupied"):
            manager.require_absent()
        manager.free.assert_called_once()
        manager.read.return_value = 0
        with patch.object(ctypes, "get_last_error", return_value=1168, create=True):
            manager.require_absent()
        with patch.object(ctypes, "get_last_error", return_value=5, create=True):
            with self.assertRaisesRegex(ValueError, "could not confirm"):
                manager.require_absent()


if __name__ == "__main__":
    unittest.main()
