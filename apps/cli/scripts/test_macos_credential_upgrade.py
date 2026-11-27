from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import macos_credential_upgrade as rehearsal
import credential_upgrade_rehearsal as shared


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


class UpgradeRehearsalTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.keychain = self.root / "guest.keychain-db"
        self.keychain.touch()
        self.trust = None
        self.events = []
        self.refuse_candidate = False
        self.fail_companion = False
        self.companion_generations = []
        self.invalid_signature = False
        self.wrong_default = False
        self.cli_path = self.root / "healthmd"
        self.packages = []
        for label in ("old", "candidate"):
            package = self.root / label
            package.mkdir()
            executables = {role: package / role for role in ("healthmd", "healthmd-mcp")}
            for role, executable in executables.items():
                executable.write_text(f"{label} {role}")
            self.packages.append((executables, {role: {"sha256": digest(path)}
                                                for role, path in executables.items()}))
        info = self.keychain.stat()
        patches = (
            patch.object(rehearsal, "disposable_account", return_value=(self.root, self.keychain, (info.st_dev, info.st_ino))),
            patch.object(rehearsal.platform, "machine", return_value="arm64"),
            patch.object(rehearsal, "run", side_effect=self.run_command),
            patch.object(shared, "run", side_effect=self.run_command),
            patch.object(shared, "check_companion", side_effect=self.check_companion),
        )
        for mock in patches:
            mock.start()
            self.addCleanup(mock.stop)

    def run_command(self, environment, directory, *command):
        self.assertEqual(directory, self.root)
        executable, operation, *args = command
        result = subprocess.CompletedProcess(command, 0, b"", b"")
        if executable == rehearsal.CODESIGN:
            role = args[-1].name
            identifier = f"md.health.cli.{role}"
            if operation == "--verify":
                self.assertIn(f'identifier "{identifier}" and anchor apple generic', args[1])
                self.assertIn('certificate leaf[subject.OU] = "67KC823C9A"', args[1])
            if operation == "-dv":
                result.stderr = (f"Identifier={identifier}\nTeamIdentifier=67KC823C9A\n"
                                 "Authority=(unavailable)\n").encode()
            if operation == "-d":
                result.stderr = f'designated => identifier "{identifier}" and anchor apple generic\n'.encode()
            if self.invalid_signature and args[-1].parent.name == "candidate":
                result.returncode = 1
            return result
        if executable == rehearsal.SECURITY:
            self.events.append(operation)
            if operation == "default-keychain":
                actual = self.keychain if not self.wrong_default else self.root / "foreign"
                result.stdout = f'    "{actual}"\n'.encode()
            else:
                self.assertEqual(tuple(args[:4]), rehearsal.ITEM)
                self.assertEqual(args[-1], self.keychain)
                if operation == "find-generic-password" and self.trust is None:
                    result.returncode = 44
                    result.stderr = b"security: The specified item could not be found in the keychain."
                if operation == "add-generic-password":
                    self.assertIsNone(self.trust)
                    self.assertEqual(args[4], "-w")
                    self.assertEqual(args[6:-1], ["-T", self.cli_path])
                    self.trust = json.loads(args[5])
                    self.assertEqual(self.trust["ownerInstallationID"], shared.OWNER)
                if operation == "delete-generic-password":
                    self.assertIsNotNone(self.trust)
                    self.trust = None
            return result
        self.assertEqual((executable, operation, args), (self.cli_path, "direct", ["devices"]))
        self.assertEqual(environment["HEALTHMD_CLI_DATA_DIR"], str(self.root / "state"))
        label, role = self.cli_path.read_text().split()
        self.assertEqual(role, "healthmd")
        self.events.append(f"{label} {'seeded' if self.trust else 'empty'}")
        output = {"schema": "healthmd.direct_devices", "schema_version": 1,
                  "installation_id": shared.OWNER, "devices": []}
        if label == "old":
            output["backend"] = "direct"
        if self.trust and not (label == "candidate" and self.refuse_candidate):
            output["devices"] = [{"installation_id": shared.PEER, "name": "Signing Fixture", "platform": "ios",
                                  "paired_at": shared.STAMP, "last_connected_at": shared.STAMP}]
        result.stdout = json.dumps(output).encode()
        return result

    def run_rehearsal(self):
        return rehearsal.rehearse("aarch64-apple-darwin", "guest", str(self.keychain), self.root, self.packages, digest)

    def check_companion(self, environment, directory, executable, phase):
        self.assertEqual(directory, self.root)
        self.assertEqual(executable, self.root / "healthmd-mcp")
        self.assertEqual(environment["HEALTHMD_CLI_DATA_DIR"], str(self.root / "state"))
        generation, role = executable.read_text().split()
        self.assertEqual(role, "healthmd-mcp")
        self.assertEqual(self.cli_path.read_text(), f"{generation} healthmd")
        self.companion_generations.append(generation)
        if self.fail_companion and phase == "candidate":
            raise ValueError("candidate MCP companion discovery failed")

    def significant_events(self):
        return [event for event in self.events if event != "default-keychain"]

    def test_same_path_upgrade_and_rollback_with_both_empty_controls(self):
        receipt = self.run_rehearsal()
        self.assertEqual(self.significant_events(), ["find-generic-password", "old empty", "add-generic-password",
                         "old seeded", "candidate seeded", "old seeded", "delete-generic-password",
                         "find-generic-password", "old empty"])
        self.assertEqual(receipt["stages"], ["initial_old", "seeded_old", "candidate", "restored_old", "cleared_old"])
        self.assertEqual(self.companion_generations, ["old", "old", "candidate", "old", "old"])
        self.assertEqual(receipt["mcp_companion_discovery_stages"], receipt["stages"])
        self.assertTrue(receipt["synthetic_item_removed"])
        self.assertIsNone(self.trust)

    def test_candidate_mismatch_cleans_the_created_item(self):
        self.refuse_candidate = True
        with self.assertRaisesRegex(ValueError, "candidate device projection differs"):
            self.run_rehearsal()
        self.assertEqual(self.significant_events()[-2:], ["candidate seeded", "delete-generic-password"])
        self.assertIsNone(self.trust)

    def test_mcp_companion_failure_cleans_the_created_item(self):
        self.fail_companion = True
        with self.assertRaisesRegex(ValueError, "candidate MCP companion discovery failed"):
            self.run_rehearsal()
        self.assertEqual(self.companion_generations, ["old", "old", "candidate"])
        self.assertIsNone(self.trust)

    def test_crossed_mcp_pin_preserves_predecessor_pair_and_cleans(self):
        files, pins = self.packages[1]
        pins["healthmd-mcp"]["sha256"] = digest(files["healthmd"])
        with self.assertRaisesRegex(ValueError, "healthmd-mcp differs from the verified package"):
            self.run_rehearsal()
        self.assertEqual(self.cli_path.read_text(), "old healthmd")
        self.assertEqual((self.root / "healthmd-mcp").read_text(), "old healthmd-mcp")
        self.assertEqual(self.companion_generations, ["old", "old"])
        self.assertIsNone(self.trust)

    def test_signature_failure_precedes_all_keychain_commands(self):
        self.invalid_signature = True
        with self.assertRaisesRegex(ValueError, "invalid Developer ID signature"):
            self.run_rehearsal()
        self.assertEqual(self.events, [])

    def test_wrong_default_refuses_before_lookup(self):
        self.wrong_default = True
        with self.assertRaisesRegex(ValueError, "not the current user default"):
            self.run_rehearsal()
        self.assertEqual(self.events, ["default-keychain"])

    def test_existing_item_never_runs_a_cli_or_changes_the_keychain(self):
        self.trust = {"existing": True}
        with self.assertRaisesRegex(ValueError, "slot is empty"):
            self.run_rehearsal()
        self.assertEqual(self.significant_events(), ["find-generic-password"])
        self.assertEqual(self.trust, {"existing": True})


if __name__ == "__main__":
    unittest.main()
