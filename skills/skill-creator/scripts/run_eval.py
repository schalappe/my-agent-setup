#!/usr/bin/env python3
# Modified by schalappe (2026-12) from anthropics/skills; see NOTICE.
"""Run trigger evaluation for a skill description.

Tests whether a skill's description makes Claude Code load the skill for a set
of queries, through headless `claude -p`. Outputs results as JSON.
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


def tool_call_triggers(block: dict, clean_name: str) -> bool:
    """Whether a tool call loads the throwaway skill, through the Skill tool or by reading its file."""
    args = block.get("input") or {}
    if block.get("name") == "Skill":
        return args.get("skill") == clean_name
    return block.get("name") == "Read" and clean_name in (args.get("file_path") or "")


def run_single_query(
    query: str,
    skill_name: str,
    skill_description: str,
    timeout: int,
    model: str | None = None,
) -> bool:
    """Run a single query and return whether the skill was triggered.

    Writes a throwaway skill under a unique name to the `.claude/skills` of a
    temp project, next to the user's installed skills, so the description
    competes as it would in real use. The installed copy of the skill under
    test is turned off: the agent could load it instead, and the run would
    count as no trigger. The first tool call decides, and the run is killed
    there. Tools are read-only, since a query may ask for anything.

    Raises RuntimeError when Claude Code itself fails, so a login or API error
    never counts as "not triggered". A timeout counts as not triggered.
    """
    clean_name = f"{skill_name}-skill-{uuid.uuid4().hex[:8]}"
    project = Path(tempfile.mkdtemp(prefix="run-eval-"))
    skill_dir = project / ".claude" / "skills" / clean_name

    try:
        skill_dir.mkdir(parents=True)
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

        settings = {"disableAllHooks": True, "skillOverrides": {skill_name: "off"}}
        cmd = [
            "claude", "-p", "--output-format", "stream-json", "--verbose",
            "--no-session-persistence", "--strict-mcp-config",
            "--settings", json.dumps(settings),
            "--tools", "Skill,Read,Glob,Grep",
        ]
        if model:
            cmd.extend(["--model", model])

        process = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=project,
        )

        deadline = time.time() + timeout
        buffer = b""
        try:
            process.stdin.write(query.encode())
            process.stdin.close()
            while time.time() < deadline:
                ready, _, _ = select.select([process.stdout], [], [], 1.0)
                if not ready:
                    continue
                chunk = os.read(process.stdout.fileno(), 8192)
                if not chunk:
                    raise RuntimeError(f"claude -p exited {process.wait()} without a result")
                buffer += chunk
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if event.get("type") == "assistant":
                        for block in event["message"]["content"]:
                            if block.get("type") == "tool_use":
                                return tool_call_triggers(block, clean_name)
                    if event.get("type") == "result":
                        if event.get("is_error"):
                            raise RuntimeError(f"claude -p failed: {event.get('result') or event.get('subtype')}")
                        return False
            return False
        finally:
            # Clean up process on any exit path (return, exception, timeout)
            if process.poll() is None:
                process.kill()
                process.wait()
    finally:
        shutil.rmtree(project, ignore_errors=True)


def run_eval(
    eval_set: list[dict],
    skill_name: str,
    description: str,
    num_workers: int,
    timeout: int,
    runs_per_query: int = 1,
    trigger_threshold: float = 0.5,
    model: str | None = None,
) -> dict:
    """Run the full eval set and return results."""
    results = []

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
                    model,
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
                # A failed run says nothing about the description, so it is left out of the rate.
                print(f"Warning: run failed: {e}", file=sys.stderr)

    failed = [query for query, triggers in query_triggers.items() if not triggers]
    if failed:
        raise RuntimeError(f"every run failed for {len(failed)} queries, starting with: {failed[0][:70]}")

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
    parser.add_argument("--model", default=None, help="Claude model to test with (default: the one configured in Claude Code)")
    parser.add_argument("--verbose", action="store_true", help="Print progress to stderr")
    args = parser.parse_args()

    eval_set = json.loads(Path(args.eval_set).read_text())
    skill_path = Path(args.skill_path)

    if not (skill_path / "SKILL.md").exists():
        print(f"Error: No SKILL.md found at {skill_path}", file=sys.stderr)
        sys.exit(1)

    name, original_description, content = parse_skill_md(skill_path)
    description = args.description or original_description

    if args.verbose:
        print(f"Evaluating: {description}", file=sys.stderr)

    output = run_eval(
        eval_set=eval_set,
        skill_name=name,
        description=description,
        num_workers=args.num_workers,
        timeout=args.timeout,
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
