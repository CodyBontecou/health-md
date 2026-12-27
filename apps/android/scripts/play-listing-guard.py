#!/usr/bin/env python3
"""Decide whether a production promotion may write the repo's Play listing.

isobot's ASO train edits the live Play listing directly and then opens a PR that copies the text
back into the repo. Until that PR merges, the repo holds the older text, and a promotion that
blindly PUTs the repo listing would undo the live change. This guard compares three versions of
each field:

- live: what Play has now (the edit's GET response);
- repo: the listing in the commit being promoted;
- previous: the listing in the previous Android release tag (what the last promotion wrote).

Result (printed as one word, exit 0):
- ``same``: live already equals the repo; nothing to send.
- ``update``: the repo changed since the previous release and Play still has the previous text
  (or has no listing yet); sending the repo text is an intended update.
Exit 1, with the differing fields, when Play holds text that is in neither the repo nor the
previous release: someone changed Play since, and the repo must be synced before promoting.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

FIELDS = {
    "title": "title.txt",
    "shortDescription": "short-description.txt",
    "fullDescription": "full-description.txt",
}


def normalize(text: str | None) -> str | None:
    if text is None:
        return None
    return text.replace("\r\n", "\n").rstrip("\n")


def read_listing(directory: Path | None) -> dict[str, str | None]:
    values: dict[str, str | None] = {}
    for field, filename in FIELDS.items():
        path = directory / filename if directory else None
        values[field] = normalize(path.read_text(encoding="utf-8")) if path and path.is_file() else None
    return values


def decide(live: dict | None, repo: dict[str, str | None], previous: dict[str, str | None]) -> tuple[str, list[str]]:
    if live is None:
        return "update", []
    live_values = {field: normalize(live.get(field)) for field in FIELDS}
    if all(live_values[field] == repo[field] for field in FIELDS):
        return "same", []
    drifted = [
        field
        for field in FIELDS
        if live_values[field] != repo[field] and live_values[field] != previous[field]
    ]
    if drifted:
        return "drift", drifted
    return "update", []


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--live", type=Path, required=True, help="Play's listing JSON, or a missing file for none")
    parser.add_argument("--repo", type=Path, required=True, help="Listing directory in the promoted commit")
    parser.add_argument("--previous", type=Path, help="Listing directory in the previous release tag")
    args = parser.parse_args(argv)

    live = json.loads(args.live.read_text(encoding="utf-8")) if args.live.is_file() else None
    result, drifted = decide(live, read_listing(args.repo), read_listing(args.previous))
    if result == "drift":
        names = ", ".join(drifted)
        print(
            f"::error title=Play listing out of sync::Google Play's listing has {names} text that is in "
            "neither this commit nor the previous release (an ASO or Play Console edit). Merge isobot's "
            "listing-sync PR, or copy the live text into play-console/listing, then promote again.",
            file=sys.stderr,
        )
        return 1
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
