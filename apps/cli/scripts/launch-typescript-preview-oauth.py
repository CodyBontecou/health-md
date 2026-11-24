#!/usr/bin/env python3
"""Start a pinned private OAuth preview with inherited native control pipes."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import runpy

UNAVAILABLE = "private installed OAuth preview unavailable"
SELECTOR = runpy.run_path(str(Path(__file__).with_name("launch-typescript-preview-agent-data.py")))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--prefix", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--manifest-sha256", required=True)
    args, rejected = parser.parse_known_args()
    if rejected:
        parser.exit(2, UNAVAILABLE + "\n")
    try:
        slot, entry = SELECTOR["pinned_dist_entry"](
            args.prefix, args.sha256, args.manifest_sha256, "private-oauth-http-main.mjs")
        runtime = slot / "runtime" / "node"
        command = [str(runtime), "--permission", "--no-warnings", "--allow-net",
                   f"--allow-fs-read={slot / 'preview'}", str(entry)]
        os.execve(runtime, command, {})
    except (ValueError, OSError):
        parser.exit(1, UNAVAILABLE + "\n")


if __name__ == "__main__":
    main()
