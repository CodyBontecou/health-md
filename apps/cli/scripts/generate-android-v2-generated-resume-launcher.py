#!/usr/bin/env python3
"""Pin-checked mechanical private variant of the unchanged raw launcher.

The recipe retains process, pipe, SDK, V8 and quiet-stream plumbing from RAW_SHA.
It removes alternate raw routes, adds generated-only metadata/custody checks and
uses the independently passed generated marker. Drift fails before compilation.
"""

import argparse
import hashlib
import subprocess
from pathlib import Path

if not __debug__:
    raise SystemExit("Run the qualifier with Python assertions enabled")
ROOT = Path(
    subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=Path(__file__).resolve().parent,
        text=True,
    ).strip()
)
RAW_SHA = "e872f1de0490af430a6091e1725db52b936aa2f7cb19a1a08ae5a8c091d4aa37"
GENERATED_SHA = "9a7b2eab6c0fb677ca19a0bfdfeaf3fd92c1661938e89a0bd09714a1b283188d"


def render(repository=ROOT):
    src = repository / "apps/cli/tests/typescript-host/android-raw-resume-launcher.cc"
    assert hashlib.sha256(src.read_bytes()).hexdigest() == RAW_SHA, (
        "raw launcher drift; review old+new boundary first"
    )
    s = src.read_text()
    start = s.index("#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)")
    end = s.index("constexpr char kUnavailable[]", start)
    s = (
        s[:start]
        + 'constexpr char kOracle[] = "healthmd-generated-atomic-owner";\nconstexpr char kJob[] = "01234567-89ab-4cde-8012-3456789ac202";\n'
        + s[end:]
    )
    start = s.index("constexpr char kArtifactSha256[]")
    end = s.index("constexpr off_t kMaxExecutableBytes", start)
    s = (
        s[:start]
        + "constexpr std::size_t kArtifactBytes = healthmd_generated_bridge::kMaximumReceiptBytes;\n"
        + s[end:]
    )
    s = s.replace(
        '"5", "--wake-timeout", "0", "--format", "json"', '"5", "--wake-timeout", "0"'
    )
    start = s.index(
        "#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)",
        s.index("struct Proof"),
    )
    end = s.index("#endif", start) + len("#endif")
    s = (
        s[:start]
        + "  unsigned awaiting_reads = 0;\n  unsigned resume_calls = 0;\n  std::size_t control_frame_bytes = 0;\n  std::size_t expected_receipt_bytes = 0;\n  std::string expected_receipt_sha256;\n  bool control_validated_before_v8 = false;\n  bool child_descriptor_verified = false;\n  bool native_descriptor_ready = false;\n  struct stat child_descriptor_before{};\n  bool abandoned = false;\n"
        + s[end:]
    )
    start = s.index(
        "#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)",
        s.index("bool ReadOutput"),
    )
    end = s.index("\nbool Accepted(", start)
    s = s[:start] + '#include "android-generated-resume-host.inc"\n' + s[end:]
    s = s.replace(
        "#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)\n  InterruptedOracle interrupted(proof);\n#endif",
        "  GeneratedOracle generated(proof);",
    )
    start = s.index(
        "#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)",
        s.index("int RunNode"),
    )
    end = s.index("#endif", start) + len("#endif")
    s = s[:start] + "  if (!InstallPort(context, generated)) return 1;" + s[end:]
    start = s.index("bool WriteProof(")
    end = s.index("\nbool ExactInvocation(", start)
    s = (
        s[:start]
        + 'bool WriteProof(const Proof& proof, bool release_authorized) {\n  Fd root(::open(healthmd_android_generated_resume_proof_root,\n                 O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));\n  if (!PrivateDirectory(root.value)) return false;\n  const auto name = "host-" + std::to_string(::getpid()) + ".json";\n  const int fd = ::openat(root.value, name.c_str(),\n                          O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);\n  if (fd < 0) return false;\n  std::FILE* output = ::fdopen(fd, "w");\n  if (!output) { ::close(fd); return false; }\n  const bool written = std::fprintf(output,\n      "{\\"node_initialized\\":%s,\\"typescript_accepted\\":%s,\\"dispatches\\":%u,"\n      "\\"spawned\\":%u,\\"reaped\\":%u,\\"child_exit\\":%d,\\"child_pid\\":%d,"\n      "\\"node_exit\\":%d,\\"staged_bytes\\":%zu,\\"release_authorized\\":%s,"\n      "\\"awaiting_reads\\":%u,\\"resume_calls\\":%u,\\"control_frame_bytes\\":%zu,"\n      "\\"expected_receipt_bytes\\":%zu,\\"expected_receipt_sha256\\":\\"%s\\","\n      "\\"control_validated_before_v8\\":%s,\\"child_descriptor_verified\\":%s,\\"abandoned\\":%s}\\n",\n      proof.node_initialized ? "true" : "false", proof.typescript_accepted ? "true" : "false",\n      proof.dispatches, proof.spawned, proof.reaped, proof.child_exit, proof.child_pid,\n      proof.node_exit, proof.staged_bytes, release_authorized ? "true" : "false",\n      proof.awaiting_reads, proof.resume_calls, proof.control_frame_bytes, proof.expected_receipt_bytes,\n      proof.expected_receipt_sha256.c_str(), proof.control_validated_before_v8 ? "true" : "false",\n      proof.child_descriptor_verified ? "true" : "false", proof.abandoned ? "true" : "false") >= 0 &&\n      std::fflush(output) == 0 && ::fsync(fd) == 0;\n  const bool closed = std::fclose(output) == 0;\n  return written && closed;\n}\n'
        + s[end:]
    )
    start = s.index(
        "#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)",
        s.index("int main("),
    )
    end = s.index("#endif", start) + len("#endif")
    s = (
        s[:start]
        + "#if defined(HEALTHMD_SYNTHETIC_GENERATED_POST_INSTALL_APPEND)\n                         proof.dispatches == 1 && proof.awaiting_reads == 0 &&\n#else\n                         proof.dispatches == 2 && proof.awaiting_reads == 1 &&\n#endif\n                         proof.resume_calls == 1 && proof.control_validated_before_v8 &&\n                         proof.child_descriptor_verified && !proof.abandoned &&\n"
        + s[end:]
    )
    s = s.replace(
        "proof.staged_bytes == kArtifactBytes",
        "proof.expected_receipt_bytes > 0 &&\n                         proof.expected_receipt_bytes <= kArtifactBytes &&\n                         proof.staged_bytes == proof.expected_receipt_bytes",
    )
    s = (
        s.replace("healthmd_android_raw_resume", "healthmd_android_generated_resume")
        .replace("android-raw-resume", "android-generated-resume")
        .replace("Android raw resume", "Android generated resume")
    )
    s = s.replace(
        '#include "android-generated-resume-conformance-config.h"',
        '#include "android-generated-resume-conformance-config.h"\n#include <span>\n#include "android-generated-control.h"\n#include "android-generated-receipt-check.h"',
    )
    s = s.replace(
        "         first.st_size == second.st_size;",
        "         first.st_size == second.st_size && first.st_mode == second.st_mode &&\n         first.st_uid == second.st_uid && first.st_nlink == second.st_nlink &&\n         first.st_mtimespec.tv_sec == second.st_mtimespec.tv_sec &&\n         first.st_mtimespec.tv_nsec == second.st_mtimespec.tv_nsec &&\n         first.st_ctimespec.tv_sec == second.st_ctimespec.tv_sec &&\n         first.st_ctimespec.tv_nsec == second.st_ctimespec.tv_nsec;",
    )
    s = s.replace(
        "  // One spare byte detects overlong output, including any stderr at all.\n",
        "  // One spare byte detects overlong output, including any stderr at all.\n  if (size > limit) return false;\n",
    )
    s = s.replace(
        "bool ExactInvocation(int argc, char** argv) {",
        'bool VerifyReleaseDescriptor(const Proof& proof) {\n  if (!proof.native_descriptor_ready) return false;\n  Fd package(::open(healthmd_android_generated_resume_package_root,\n                    O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));\n  if (!PrivateDirectory(package.value)) return false;\n  Fd native(::openat(package.value, "native", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));\n  struct stat after{};\n  return PrivateDirectory(native.value) && VerifyOracle(native.value, &proof.child_descriptor_before,\n      after, Clock::now() + std::chrono::seconds(5));\n}\n\nbool ExactInvocation(int argc, char** argv) {',
    )
    s = s.replace(
        "    const bool release = proof.node_exit == 0",
        "    if (proof.native_descriptor_ready)\n      proof.child_descriptor_verified = proof.child_descriptor_verified && VerifyReleaseDescriptor(proof);\n    const bool release = proof.node_exit == 0",
    )
    assert "HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER" not in s
    assert "kArtifactSha256" not in s
    s = s.replace(
        "__healthmdAndroidRawResumeAccepted", "__healthmdAndroidGeneratedResumeAccepted"
    )
    assert hashlib.sha256(s.encode()).hexdigest() == GENERATED_SHA, (
        "derived source differs from passed launcher"
    )
    return s


def generate(output):
    output = Path(output).resolve()
    assert ROOT / ".pi/rn-migration" in output.parents and not output.exists()
    assert output.name == "android-generated-resume-launcher.cc"
    output.write_text(render())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    generate(parser.parse_args().output)
