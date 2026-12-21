"""Final 300-second gate, including checkout, setup, queue, cache and reporting."""
import datetime as dt
import json
import os
from pathlib import Path
import urllib.request

CI_WORKFLOW = ".github/workflows/ci.yml"


def verify(receipts, sha, started, now):
    expected = {"contracts", "core", "cli", "practice", "wake", "consumer"}
    if len(receipts) != 6 or {r.get("lane") for r in receipts} != expected:
        raise ValueError("Exactly six distinct group receipts are required")
    elapsed = (now - started).total_seconds()
    for r in receipts:
        if r.get("status") != "passed" or r.get("exit_code") != 0 or r.get("source_sha") != sha or r.get("working_tree_dirty"):
            raise ValueError(f"Unqualified lane: {r.get('lane')}")
        begin = dt.datetime.fromisoformat(r["started_at"])
        end = dt.datetime.fromisoformat(r["finished_at"])
        if not started <= begin <= end <= now or not 0 <= r["elapsed_seconds"] <= 90:
            raise ValueError("Stale or over-budget lane receipt")
    if not 0 <= elapsed <= 300:
        raise ValueError(f"End-to-end CI took {elapsed:.3f}s; limit is 300s")
    return elapsed


def _timestamp(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def budget_start(run, jobs, workflow_ref, runner_name):
    """When the 300-second clock starts.

    Run directly, ci.yml counts from workflow creation (initial runner queue
    included); a rerun counts from the new attempt. Called from another workflow
    (e.g. android-play-release.yml), the run was created for that caller and
    its earlier jobs are not CI time: count from when this job was queued, so
    queue, setup, cache and reporting still count. If this job cannot be
    identified, keep the stricter run-level clock.
    """
    run_start = _timestamp(run["created_at"] if run["run_attempt"] == 1 else run["run_started_at"])
    path = workflow_ref.split("@", 1)[0]
    if not path or path.endswith("/" + CI_WORKFLOW):
        return run_start
    mine = [j for j in jobs if j.get("runner_name") == runner_name and j.get("status") == "in_progress"]
    if len(mine) != 1 or not mine[0].get("created_at"):
        return run_start
    return max(run_start, _timestamp(mine[0]["created_at"]))


def _get(url, token):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=10) as response:
        return json.load(response)


if __name__ == "__main__":
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    token = os.environ["GH_TOKEN"]
    url = f"{api}/repos/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    run = _get(url, token)
    workflow_ref = os.environ.get("GITHUB_WORKFLOW_REF", "")
    jobs = []
    if not workflow_ref.split("@", 1)[0].endswith("/" + CI_WORKFLOW):
        jobs = _get(f"{url}/attempts/{run['run_attempt']}/jobs?per_page=100", token).get("jobs", [])
    started = budget_start(run, jobs, workflow_ref, os.environ.get("RUNNER_NAME", ""))
    receipts = [json.loads(p.read_text()) for p in Path(".pi/ci-receipts").rglob("*.json")]
    elapsed = verify(receipts, os.environ.get("HEALTHMD_CI_SOURCE_SHA", os.environ["GITHUB_SHA"]), started, dt.datetime.now(dt.timezone.utc))
    print(f"All six groups passed in {elapsed:.3f}s including orchestration (clock from {started.isoformat()})")
