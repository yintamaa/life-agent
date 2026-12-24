"""Reuse a real green main run only when task Markdown is the entire difference."""
import json
import os
import re
import subprocess
import time
import urllib.request


def git(*args):
    return subprocess.check_output(["git", *args], timeout=15)


def records_only(base, head):
    if not re.fullmatch("[0-9a-f]{40}", base) or base == head or base == "0"*40:
        return False
    if subprocess.run(["git", "merge-base", "--is-ancestor", base, head], timeout=10).returncode:
        return False
    paths = git("diff", "--no-renames", "--name-only", "-z", base, head).split(b"\0")[:-1]
    return bool(paths) and all(p.startswith(b"tasks/") and p.endswith(b".md") for p in paths)


def eligible(run, repo):
    return (run["event"] == "push" and run["head_branch"] == "main"
            and run["head_repository"]["full_name"] == repo
            and run["path"] == ".github/workflows/task-delivery.yml")


def verified(jobs, sha):
    for name in ("android", "ios"):
        matches = [j for j in jobs if j["name"] == name]
        if len(matches) != 1:
            return False
        job = matches[0]
        if job["head_sha"] != sha or job["conclusion"] != "success":
            return False
        step = "Run sh scripts/mobile-test.sh ios" if name == "ios" else "Verify paired Android WebView on an isolated emulator"
        if not any(s["name"] == step and s["conclusion"] == "success" for s in job["steps"]):
            return False
    return True


def plan(event, head, repo, api, wait=time.sleep):
    if event.get("forced") or event.get("after") != head or not records_only(event["before"], head):
        return None
    runs = api("workflows/task-delivery.yml/runs?branch=main&event=push&per_page=30")["workflow_runs"]
    for run in runs:
        sha = run["head_sha"]
        if not eligible(run, repo) or not records_only(sha, head):
            continue
        # A prior record-only run may itself have skipped the mobile jobs.
        # Only follow immutable, actually executed evidence, never skipped checks.
        for attempt in range(11):
            if run["status"] == "completed":
                break
            if sha != event["before"] or attempt == 10:
                return None
            wait(30)
            run = api(f"runs/{run['id']}")
            if not eligible(run, repo) or run["head_sha"] != sha:
                return None
        if run["conclusion"] != "success":
            return None
        jobs = api(f"runs/{run['id']}/jobs?filter=latest")["jobs"]
        if verified(jobs, sha):
            return run["id"], sha
        if {j["name"] for j in jobs if j["conclusion"] == "skipped"} != {"ios", "android"}:
            return None
    return None


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    def api(path):
        url = f"https://api.github.com/repos/{repo}/actions/{path}"
        with urllib.request.urlopen(url, timeout=8) as response:
            return json.load(response)
    proof = None
    if os.environ["GITHUB_EVENT_NAME"] == "push" and os.environ["GITHUB_REF"] == "refs/heads/main":
        try:
            with open(os.environ["GITHUB_EVENT_PATH"]) as f:
                proof = plan(json.load(f), os.environ["GITHUB_SHA"], repo, api)
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as err:
            print("Mobile verification required:", type(err).__name__)
    note = "Run mobile verification for this revision."
    if proof:
        run_id, sha = proof
        note = f"Task Markdown only. Android and iOS passed on [{sha}](https://github.com/{repo}/actions/runs/{run_id})."
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            print("reuse=true", file=f)
    print(note)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
        print(note, file=f)


if __name__ == "__main__":
    main()
