#!/usr/bin/env python3
# Modified by schalappe (2026-12) from anthropics/skills; see NOTICE.
"""Run trigger evaluation for a skill description.

Tests whether a skill's description makes the agent trigger (read the skill)
for a set of queries, through headless Pi (`pi -p --mode json`). Outputs
results as JSON.
"""

import argparse
import json
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

from scripts.utils import parse_skill_md


# The user-level skill folders Pi discovers. A trigger run loads them explicitly instead (see competitor_skills).
USER_SKILL_ROOTS = [Path.home() / ".agents" / "skills", Path.home() / ".pi" / "agent" / "skills"]


def competitor_skills(skill_name: str) -> list[str]:
    """Every installed user-level skill except the one under test.

    Pi would also discover the installed copy of the skill under test, next to
    the throwaway one with the candidate description: the agent could read the
    installed copy, and the run would count as no trigger. So trigger runs
    pass `--no-skills` and load these folders one by one instead.
    """
    return sorted(
        str(skill_dir)
        for root in USER_SKILL_ROOTS
        if root.is_dir()
        for skill_dir in root.iterdir()
        if (skill_dir / "SKILL.md").is_file() and skill_dir.name != skill_name
    )


def run_single_query(
    query: str,
    skill_name: str,
    skill_description: str,
    timeout: int,
    project_root: str,
    model: str | None = None,
    competitors: list[str] | None = None,
) -> bool:
    """Run a single query and return whether the skill was triggered.

    Writes a throwaway skill under a unique name to a temp dir and loads it
    with `--skill`, next to the user's other installed skills
    (competitor_skills), so the description competes as it would in real use. Pi loads a skill by reading
    its SKILL.md, so the first tool call decides: a `read` of the throwaway
    SKILL.md is a trigger, anything else is not. The decision is taken on the
    streamed `toolcall_end` event, before the tool runs, and the run is killed
    there. Tools are read-only, since a query may ask for anything.
    """
    clean_name = f"{skill_name}-skill-{uuid.uuid4().hex[:8]}"
    skill_root = Path(tempfile.mkdtemp(prefix="run-eval-"))
    skill_dir = skill_root / clean_name

    try:
        skill_dir.mkdir()
        # Use YAML block scalar to avoid breaking on quotes in description
        indented_desc = "\n  ".join(skill_description.split("\n"))
        (skill_dir / "SKILL.md").write_text(
            f"---\n"
            f"name: {clean_name}\n"
            f"description: |\n"
            f"  {indented_desc}\n"
            f"---\n\n"
            f"# {skill_name}\n\n"
            f"This skill handles: {skill_description}\n"
        )

        cmd = [
            "pi", "-p", "--mode", "json", "--no-skills",
            "--skill", str(skill_dir),
            *[arg for path in competitors or [] for arg in ("--skill", path)],
            "--tools", "read,grep,find,ls",
            "--no-session", "--no-extensions", "--no-mcp", "--no-prompt-templates", "--no-themes", "--no-approve",
        ]
        if model:
            cmd.extend(["--model", model])
        cmd.extend(["--", query])

        process = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=project_root,
        )

        deadline = time.time() + timeout
        buffer = ""
        try:
            while time.time() < deadline:
                ready, _, _ = select.select([process.stdout], [], [], 1.0)
                if not ready:
                    continue
                chunk = os.read(process.stdout.fileno(), 8192)
                if not chunk:
                    return False  # Pi exited without calling a tool
                buffer += chunk.decode("utf-8", errors="replace")
                while "\n" in buffer:
                    line, buffer = buffer.split("\n", 1)
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    update = event.get("assistantMessageEvent") or {}
                    if event.get("type") == "message_update" and update.get("type") == "toolcall_end":
                        call = update.get("toolCall") or {}
                        path = (call.get("arguments") or {}).get("path") or ""
                        return call.get("name") == "read" and clean_name in path
                    if event.get("type") == "agent_settled":
                        return False
            return False
        finally:
            # Clean up process on any exit path (return, exception, timeout)
            if process.poll() is None:
                process.kill()
                process.wait()
    finally:
        shutil.rmtree(skill_root, ignore_errors=True)


def run_eval(
    eval_set: list[dict],
    skill_name: str,
    description: str,
    num_workers: int,
    timeout: int,
    project_root: Path,
    runs_per_query: int = 1,
    trigger_threshold: float = 0.5,
    model: str | None = None,
) -> dict:
    """Run the full eval set and return results."""
    results = []
    competitors = competitor_skills(skill_name)

    with ProcessPoolExecutor(max_workers=num_workers) as executor:
        future_to_info = {}
        for item in eval_set:
            for run_idx in range(runs_per_query):
                future = executor.submit(
                    run_single_query,
                    item["query"],
                    skill_name,
                    description,
                    timeout,
                    str(project_root),
                    model,
                    competitors,
                )
                future_to_info[future] = (item, run_idx)

        query_triggers: dict[str, list[bool]] = {}
        query_items: dict[str, dict] = {}
        for future in as_completed(future_to_info):
            item, _ = future_to_info[future]
            query = item["query"]
            query_items[query] = item
            if query not in query_triggers:
                query_triggers[query] = []
            try:
                query_triggers[query].append(future.result())
            except Exception as e:
                print(f"Warning: query failed: {e}", file=sys.stderr)
                query_triggers[query].append(False)

    for query, triggers in query_triggers.items():
        item = query_items[query]
        trigger_rate = sum(triggers) / len(triggers)
        should_trigger = item["should_trigger"]
        if should_trigger:
            did_pass = trigger_rate >= trigger_threshold
        else:
            did_pass = trigger_rate < trigger_threshold
        results.append({
            "query": query,
            "should_trigger": should_trigger,
            "trigger_rate": trigger_rate,
            "triggers": sum(triggers),
            "runs": len(triggers),
            "pass": did_pass,
        })

    passed = sum(1 for r in results if r["pass"])
    total = len(results)

    return {
        "skill_name": skill_name,
        "description": description,
        "results": results,
        "summary": {
            "total": total,
            "passed": passed,
            "failed": total - passed,
        },
    }


def main():
    parser = argparse.ArgumentParser(description="Run trigger evaluation for a skill description")
    parser.add_argument("--eval-set", required=True, help="Path to eval set JSON file")
    parser.add_argument("--skill-path", required=True, help="Path to skill directory")
    parser.add_argument("--description", default=None, help="Override description to test")
    parser.add_argument("--num-workers", type=int, default=10, help="Number of parallel workers")
    parser.add_argument("--timeout", type=int, default=30, help="Timeout per query in seconds")
    parser.add_argument("--runs-per-query", type=int, default=3, help="Number of runs per query")
    parser.add_argument("--trigger-threshold", type=float, default=0.5, help="Trigger rate threshold")
    parser.add_argument("--model", default=None, help="Pi model (provider/id) to test with (default: Pi's configured model)")
    parser.add_argument("--verbose", action="store_true", help="Print progress to stderr")
    args = parser.parse_args()

    eval_set = json.loads(Path(args.eval_set).read_text())
    skill_path = Path(args.skill_path)

    if not (skill_path / "SKILL.md").exists():
        print(f"Error: No SKILL.md found at {skill_path}", file=sys.stderr)
        sys.exit(1)

    name, original_description, content = parse_skill_md(skill_path)
    description = args.description or original_description
    project_root = Path.cwd()

    if args.verbose:
        print(f"Evaluating: {description}", file=sys.stderr)

    output = run_eval(
        eval_set=eval_set,
        skill_name=name,
        description=description,
        num_workers=args.num_workers,
        timeout=args.timeout,
        project_root=project_root,
        runs_per_query=args.runs_per_query,
        trigger_threshold=args.trigger_threshold,
        model=args.model,
    )

    if args.verbose:
        summary = output["summary"]
        print(f"Results: {summary['passed']}/{summary['total']} passed", file=sys.stderr)
        for r in output["results"]:
            status = "PASS" if r["pass"] else "FAIL"
            rate_str = f"{r['triggers']}/{r['runs']}"
            print(f"  [{status}] rate={rate_str} expected={r['should_trigger']}: {r['query'][:70]}", file=sys.stderr)

    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
