#!/usr/bin/env python3
"""Boundary tests for the offline desktop preview packager."""

from hashlib import sha256
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import stat
import struct
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

SCRIPT = Path(__file__).with_name("package-typescript-preview.py")
spec = importlib.util.spec_from_file_location("preview_distribution", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def tar_payload(entries, compression="gz"):
    data = BytesIO()
    with tarfile.open(fileobj=data, mode="w:" + compression) as archive:
        for name, raw in entries:
            member = tarfile.TarInfo(name)
            member.size = len(raw)
            archive.addfile(member, BytesIO(raw))
    return data.getvalue()


def preview_entries():
    package = json.dumps({"name": "@healthmd/typescript-preview", "type": "module", "private": True,
                          "bin": module.ROLES, "version": "0.0.1"}).encode()
    return [("package/package.json", package), *[
        (f"package/{entry}", b"#!/usr/bin/env node\n")
        for entry in module.ROLES.values()
    ]]


class PreviewDistributionTests(unittest.TestCase):
    def test_reproducible_posix_package_preserves_runtime_and_modes(self):
        base = "node-v26.13.0-darwin-arm64"
        node = struct.pack("<8I", 0xFEEDFACF, 0x0100000C, 0, 2, 0, 0, 0, 0)
        runtime = tar_payload([(f"{base}/bin/node", node), (f"{base}/LICENSE", b"node license")])
        target = "aarch64-apple-darwin"
        with TemporaryDirectory() as tmp, patch.dict(module.RUNTIMES, {
            target: ("darwin-arm64", "tar.gz", sha256(runtime).hexdigest()),
        }):
            root = Path(tmp)
            upstream, preview = root / "runtime", root / "preview"
            upstream.write_bytes(runtime)
            preview.write_bytes(tar_payload(preview_entries()))
            digest = sha256(preview.read_bytes()).hexdigest()
            paths = [root / "preview-a.tar.gz", root / "preview-b.tar.gz"]
            for output in paths:
                module.package(target, upstream, preview, digest, output)
            self.assertEqual(paths[0].read_bytes(), paths[1].read_bytes())
            with tarfile.open(paths[0]) as archive:
                manifest = json.load(archive.extractfile("manifest.json"))
                self.assertEqual(manifest["target"], target)
                self.assertEqual(manifest["files"]["runtime/node"]["sha256"], sha256(node).hexdigest())
                self.assertEqual(archive.extractfile("runtime/node").read(), node)
                self.assertEqual(archive.getmember("runtime/node").mode, 0o755)
                for role in module.ROLES:
                    self.assertEqual(archive.getmember(f"bin/{role}").mode, 0o755)
            with self.assertRaises(FileExistsError):
                module.package(target, upstream, preview, digest, paths[0])
            self.assertEqual(paths[0].read_bytes(), paths[1].read_bytes())

    def test_windows_archive_uses_pe_runtime_and_batch_wrappers(self):
        node = bytearray(128)
        node[:2] = b"MZ"
        struct.pack_into("<I", node, 60, 64)
        node[64:70] = b"PE\0\0\x64\x86"
        node[88:90] = b"\x0b\x02"
        data = BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("node-v26.13.0-win-x64/node.exe", node)
            archive.writestr("node-v26.13.0-win-x64/LICENSE", b"node license")
        target = "x86_64-pc-windows-msvc"
        digest = sha256(data.getvalue()).hexdigest()
        with TemporaryDirectory() as tmp, patch.dict(module.RUNTIMES, {target: ("win-x64", "zip", digest)}):
            root = Path(tmp)
            upstream, preview, output = root / "runtime.zip", root / "preview.tgz", root / "out.zip"
            upstream.write_bytes(data.getvalue())
            preview.write_bytes(tar_payload(preview_entries()))
            module.package(target, upstream, preview, sha256(preview.read_bytes()).hexdigest(), output)
            with ZipFile(output) as archive:
                self.assertEqual(archive.read("runtime/node.exe"), node)
                self.assertEqual(stat.S_IMODE(archive.getinfo("runtime/node.exe").external_attr >> 16), 0o755)
                self.assertIn(b"preview\\dist\\desktop\\mcp-launcher-main.js",
                              archive.read("bin/healthmd-mcp-js-preview.cmd"))

    def test_preview_refuses_nonportable_paths_and_ambiguous_members(self):
        for addon in (("package/dist/../escape.js", b"bad"),
                      ("package/dist/AUX.js", b"bad"),
                      ("package/dist/Desktop/foo.js", b"bad"),
                      ("package/dist/desktop/main.js", b"duplicate"),
                      ("package/dist/desktop.js", b"file"),
                      ("package/dist/tool.exe", b"bad")):
            entries = preview_entries() + [addon]
            if addon[0].endswith("desktop.js"):
                entries.append(("package/dist/desktop.js/child.js", b"bad"))
            with self.subTest(addon=addon[0]), self.assertRaises(ValueError):
                module.unpack_preview(tar_payload(entries))

    def test_enforces_upstream_digest_and_compatible_linux_architecture(self):
        node = bytearray(64)
        node[:7] = b"\x7fELF\x02\x01\x01"
        struct.pack_into("<HH", node, 16, 3, 183)
        module.check_image(node, "linux-arm64")
        with self.assertRaises(ValueError):
            module.check_image(node, "linux-x64")
        with TemporaryDirectory() as tmp:
            file = Path(tmp) / "runtime"
            file.write_bytes(node)
            with self.assertRaises(ValueError):
                module.bounded_input(file, 128, "0" * 64)
            with self.assertRaises(ValueError):
                module.bounded_input(file, 32, sha256(node).hexdigest())


if __name__ == "__main__":
    unittest.main()
