from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import struct
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


SCRIPT = Path(__file__).with_name("prepare-signed-credential-upgrade.py").resolve()
MAC = "aarch64-apple-darwin"
LINUX = "x86_64-unknown-linux-gnu"
WINDOWS = "x86_64-pc-windows-msvc"
TARGETS = (MAC, "x86_64-apple-darwin", "aarch64-unknown-linux-gnu", LINUX, WINDOWS)


def image(target, marker):
    header = bytearray(128)
    if target.endswith("-apple-darwin"):
        cpu = 0x0100000C if target == MAC else 0x01000007
        struct.pack_into("<IIII", header, 0, 0xFEEDFACF, cpu, 0, 2)
    elif target.endswith("-linux-gnu"):
        header[:7] = b"\x7fELF\x02\x01\x01"
        machine = 62 if target == LINUX else 183
        struct.pack_into("<HH", header, 16, 3, machine)
    else:
        header[:2] = b"MZ"
        struct.pack_into("<I", header, 60, 80)
        header[80:86] = b"PE\0\0\x64\x86"
        struct.pack_into("<H", header, 104, 0x020B)
    return bytes(header) + marker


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
        for target in TARGETS:
            with self.subTest(target=target):
                suffix = ".exe" if target == WINDOWS else ""
                cli = image(target, b"old")
                mcp = image(target, b"mcp")
                old = self.archive(f"old-{target}", target,
                                   {f"release/healthmd{suffix}": cli, f"release/healthmd-mcp{suffix}": mcp})
                new_cli = image(target, b"candidate")
                candidate = self.archive(f"candidate-{target}", target,
                                         {f"healthmd{suffix}": new_cli, f"healthmd-mcp{suffix}": mcp})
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
        files = {"healthmd": image(MAC, b"old"), "healthmd-mcp": image(MAC, b"mcp")}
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
        old = self.archive("old", WINDOWS, {"healthmd.exe": image(WINDOWS, b"old"),
                                            "healthmd-mcp.exe": image(WINDOWS, b"mcp")})
        roles = {"healthmd.exe": image(WINDOWS, b"new"), "healthmd-mcp.exe": image(WINDOWS, b"mcp")}
        for label, files, reason in (
            ("escape", {**roles, "../outside": b"data"}, "failed safe extraction"),
            ("duplicate", {**roles, "other/healthmd.exe": b"second"}, "exactly one healthmd.exe"),
            ("missing", {"healthmd.exe": roles["healthmd.exe"]}, "exactly one healthmd-mcp.exe"),
            ("split", {"healthmd.exe": roles["healthmd.exe"],
                       "other/healthmd-mcp.exe": roles["healthmd-mcp.exe"]}, "separates the two"),
        ):
            with self.subTest(label=label):
                result = self.run_preflight(WINDOWS, old, self.archive(label, WINDOWS, files))
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(reason, result.stderr)

    def test_rejects_crossed_architectures_and_truncated_headers_in_both_roles(self):
        old = self.archive("old", LINUX, {"healthmd": image(LINUX, b"old"),
                                         "healthmd-mcp": image(LINUX, b"mcp")})
        for role, crossed in (("healthmd", image("aarch64-unknown-linux-gnu", b"candidate")),
                              ("healthmd-mcp", image(MAC, b"candidate")),
                              ("healthmd-mcp", image(LINUX, b"candidate")[:20])):
            with self.subTest(role=role, size=len(crossed)):
                candidate = self.archive(f"{role}-{len(crossed)}", LINUX, {
                    "healthmd": image(LINUX, b"candidate"),
                    "healthmd-mcp": image(LINUX, b"candidate-mcp"),
                    role: crossed,
                })
                result = self.run_preflight(LINUX, old, candidate)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(f"candidate archive {role} image does not match {LINUX}", result.stderr)

        candidate = self.archive("valid-candidate", LINUX, {
            "healthmd": image(LINUX, b"candidate"), "healthmd-mcp": image(LINUX, b"candidate-mcp"),
        })
        crossed_old = self.archive("crossed-old", LINUX, {
            "healthmd": image(LINUX, b"old"), "healthmd-mcp": image("aarch64-unknown-linux-gnu", b"old-mcp"),
        })
        result = self.run_preflight(LINUX, crossed_old, candidate)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn(f"old archive healthmd-mcp image does not match {LINUX}", result.stderr)

    def test_rejects_wrong_pe_machine_optional_header_and_offset(self):
        old = self.archive("old", WINDOWS, {"healthmd.exe": image(WINDOWS, b"old"),
                                            "healthmd-mcp.exe": image(WINDOWS, b"mcp")})
        for field, offset, value in (("<H", 84, 0xAA64), ("<H", 104, 0x010B), ("<I", 60, 0xFFFFFFFF)):
            with self.subTest(offset=offset):
                crossed = bytearray(image(WINDOWS, b"new-mcp"))
                struct.pack_into(field, crossed, offset, value)
                candidate = self.archive(f"crossed-{offset}", WINDOWS, {
                    "healthmd.exe": image(WINDOWS, b"new"), "healthmd-mcp.exe": bytes(crossed),
                })
                result = self.run_preflight(WINDOWS, old, candidate)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(f"candidate archive healthmd-mcp.exe image does not match {WINDOWS}", result.stderr)


if __name__ == "__main__":
    unittest.main()
