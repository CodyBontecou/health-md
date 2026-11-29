"""Fail when a credential-shaped literal is committed to a tracked text file."""

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
ENHANCER = ROOT / "apps" / "android" / "screenshots" / "enhance.py"

# High-confidence token formats only, so the scan stays free of false positives.
PATTERNS = {
    "Replicate API token": r"r8_[A-Za-z0-9]{30,}",
    "GitHub token": r"(gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})",
    "AWS access key id": r"AKIA[0-9A-Z]{16}",
    "Anthropic API key": r"sk-ant-[A-Za-z0-9_-]{30,}",
}


def _redact(line):
    for pattern in PATTERNS.values():
        line = re.sub(pattern, "<redacted>", line)
    return line


class NoHardcodedSecretsTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("git") and (ROOT / ".git").exists(), "needs a git checkout")
    def test_tracked_text_files_contain_no_tokens(self):
        findings = []
        for label, pattern in PATTERNS.items():
            result = subprocess.run(
                ["git", "grep", "-nIE", pattern],
                cwd=ROOT, capture_output=True, text=True,
            )
            self.assertIn(result.returncode, (0, 1), result.stderr)
            findings += [f"{label}: {_redact(line)}" for line in result.stdout.splitlines()]
        self.assertEqual(findings, [], "Move these credentials to the environment:\n" + "\n".join(findings))

    def test_redaction_never_echoes_a_token(self):
        sample = "token = 'r8_" + "a" * 40 + "'"
        self.assertEqual(_redact(sample), "token = '<redacted>'")

    def test_screenshot_enhancer_requires_token_from_environment(self):
        env = {k: v for k, v in os.environ.items() if k != "REPLICATE_API_TOKEN"}
        result = subprocess.run(
            # An unknown slug keeps a regressed script from ever reaching the network.
            [sys.executable, "-I", str(ENHANCER), "__no_such_slug__"],
            env=env, capture_output=True, text=True, timeout=30,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("REPLICATE_API_TOKEN is not set", result.stderr)
        self.assertNotIn("Valid slugs", result.stdout)


if __name__ == "__main__":
    unittest.main()
