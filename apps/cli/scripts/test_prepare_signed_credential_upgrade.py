from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


SCRIPT = Path(__file__).with_name("prepare-signed-credential-upgrade.py").resolve()
MAC = "aarch64-apple-darwin"
WINDOWS = "x86_64-pc-windows-msvc"


class PreflightTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def archive(self, label, target, files):
        directory = self.root / label
        directory.mkdir()
        if target == WINDOWS:
            archive = directory / f"healthmd-cli-{target}.zip"
            with ZipFile(archive, "w") as bundle:
                for name, content in files.items():
                    bundle.writestr(name, content)
        else:
            archive = directory / f"healthmd-cli-{target}.tar.xz"
            with tarfile.open(archive, "w:xz") as bundle:
                for name, content in files.items():
                    member = tarfile.TarInfo(name)
                    member.mode = 0o755
                    member.size = len(content)
                    bundle.addfile(member, BytesIO(content))
        return str(archive), sha256(archive.read_bytes()).hexdigest()

    def run_preflight(self, target, old, candidate):
        return subprocess.run([sys.executable, "-B", SCRIPT, "--target", target,
                               "--old", *old, "--candidate", *candidate],
                              capture_output=True, text=True, timeout=15)

    def test_exact_distinct_archives_on_each_target(self):
        for target in (MAC, "x86_64-apple-darwin", "aarch64-unknown-linux-gnu", "x86_64-unknown-linux-gnu", WINDOWS):
            with self.subTest(target=target):
                suffix = ".exe" if target == WINDOWS else ""
                cli = b"synthetic archived executable"
                old = self.archive(f"old-{target}", target,
                                   {f"release/healthmd{suffix}": cli, f"release/healthmd-mcp{suffix}": b"mcp"})
                new_cli = b"synthetic candidate executable"
                candidate = self.archive(f"candidate-{target}", target,
                                         {f"healthmd{suffix}": new_cli, f"healthmd-mcp{suffix}": b"mcp"})
                result = self.run_preflight(target, old, candidate)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stderr, "")
                receipt = json.loads(result.stdout)
                self.assertEqual(receipt["target"], target)
                self.assertEqual(receipt["old"]["archive_sha256"], old[1])
                self.assertEqual(receipt["candidate"]["archive_sha256"], candidate[1])
                self.assertEqual(receipt["old"]["executables"]["healthmd"],
                                 {"bytes": len(cli), "sha256": sha256(cli).hexdigest()})
                self.assertFalse(receipt["native_signature_verified"])
                self.assertFalse(receipt["native_credentials_exercised"])
                self.assertNotIn(str(self.root), result.stdout)

    def test_refuses_reused_pin_repackaged_cli_and_crossed_archive(self):
        files = {"healthmd": b"old", "healthmd-mcp": b"mcp"}
        old = self.archive("old", MAC, files)
        repackaged = self.archive("repackaged", MAC, {**files, "README": b"different archive"})
        for candidate, reason in (
            (old, "distinct SHA-256 pins"),
            (repackaged, "same healthmd executable"),
            ((repackaged[0], "0" * 64), "differs from its SHA-256 pin"),
            ((repackaged[0], "G" * 64), "lowercase SHA-256 pin"),
        ):
            with self.subTest(reason=reason):
                result = self.run_preflight(MAC, old, candidate)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(reason, result.stderr)

    def test_refuses_unsafe_archive_and_ambiguous_executable_roles(self):
        old = self.archive("old", WINDOWS, {"healthmd.exe": b"old", "healthmd-mcp.exe": b"mcp"})
        roles = {"healthmd.exe": b"new", "healthmd-mcp.exe": b"mcp"}
        for label, files, reason in (
            ("escape", {**roles, "../outside": b"data"}, "failed safe extraction"),
            ("duplicate", {**roles, "other/healthmd.exe": b"second"}, "exactly one healthmd.exe"),
            ("missing", {"healthmd.exe": b"new"}, "exactly one healthmd-mcp.exe"),
            ("split", {"healthmd.exe": b"new", "other/healthmd-mcp.exe": b"mcp"}, "separates the two"),
        ):
            with self.subTest(label=label):
                result = self.run_preflight(WINDOWS, old, self.archive(label, WINDOWS, files))
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(reason, result.stderr)


if __name__ == "__main__":
    unittest.main()
