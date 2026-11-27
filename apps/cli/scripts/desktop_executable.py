"""Recognize the executable image headers used by desktop release targets."""

import struct
from typing import BinaryIO


TARGET_PLATFORMS = {
    "aarch64-apple-darwin": "darwin-arm64",
    "x86_64-apple-darwin": "darwin-x64",
    "aarch64-unknown-linux-gnu": "linux-arm64",
    "x86_64-unknown-linux-gnu": "linux-x64",
    "x86_64-pc-windows-msvc": "win-x64",
}


def matches_image(stream: BinaryIO, platform: str) -> bool:
    header = stream.read(64)
    if platform in ("darwin-arm64", "darwin-x64"):
        cpu = 0x0100000C if platform == "darwin-arm64" else 0x01000007
        return (len(header) >= 32 and struct.unpack_from("<II", header) == (0xFEEDFACF, cpu)
                and struct.unpack_from("<I", header, 12)[0] == 2)
    if platform in ("linux-arm64", "linux-x64"):
        if len(header) != 64 or not header.startswith(b"\x7fELF\x02\x01\x01"):
            return False
        machine = 183 if platform == "linux-arm64" else 62
        image_type, image_machine = struct.unpack_from("<HH", header, 16)
        return image_type in (2, 3) and image_machine == machine
    if platform != "win-x64" or len(header) != 64 or not header.startswith(b"MZ"):
        return False
    offset = struct.unpack_from("<I", header, 60)[0]
    if offset < len(header):
        return False
    stream.seek(offset)
    pe = stream.read(26)
    return pe.startswith(b"PE\0\0\x64\x86") and pe[24:26] == b"\x0b\x02"
