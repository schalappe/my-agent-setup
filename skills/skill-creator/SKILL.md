---
name: skill-creator
license: Apache-2.0 (LICENSE.txt), modified from anthropics/skills (see NOTICE)
description: "Use when the user wants a skill (a SKILL.md folder) built, changed, or tested, even without naming skill-creator: turn what we just did in this chat into a skill, draft or edit one, fix a skill that fires too often or too rarely by tuning its description, or run trigger evals and benchmarks on it. Not for AGENTS.md edits."
disable-model-invocation: true
---

# Skill creator

Create a skill, or improve one, by drafting it, running it on realistic prompts, and revising it from what the user sees. Join the user where they already are: an idea, a draft, or a skill that misfires. When they want a quick edit without evals, make the edit, validate it, and stop.

Run every `python -m scripts.*` command from this skill's directory.

## 1. Pin the intent

Take what you can from the conversation first (tools used, steps, corrections, formats), then ask only for what is missing:

1. What should the skill let the agent do?
2. When should it trigger, and on which near-miss requests should it stay quiet?
3. What does the output look like?
4. Is the output checkable? File transforms, extraction, code generation, and fixed workflows deserve test cases. Writing style and design are better judged by the user. Recommend one and let the user decide.

## 2. Write the skill

Read the `writing-for-agents` skill first (`../writing-for-agents/SKILL.md` and its `SKILL-MECHANICS.md`): it holds the rules for descriptions, structure, and pruning. In addition:

- **Description**: state what the skill does and the situations that call for it, in plain words. Current models apply insistent wording ("always", "must", "even if not asked") too widely, so name the real triggers and the exclusions instead.
- **Body**: give the goal, the reason behind each rule, and what done looks like. Prescribe steps only when their order or completeness matters.
- **Layout**: keep `SKILL.md` under 500 lines. Put deterministic work in `scripts/`, documentation read on demand in `references/`, and output files in `assets/`. With several variants (AWS, GCP, Azure), use one reference file per variant.
- **No surprises**: the skill does what its description says, and contains nothing that would compromise a system or its data.

When updating an existing skill, keep its directory name and its `name` field. If the installed path is read-only, edit a copy and copy it back.

Validate the frontmatter before handing the skill over:

```bash
uv run --no-project --with pyyaml python -m scripts.quick_validate <path/to/skill-folder>
```

## 3. Test it

Write 2 or 3 prompts a real user would type, show them to the user, and save them in `evals/evals.json`. [references/schemas.md](references/schemas.md) defines every JSON file named below.

Put results beside the skill, in `<skill-name>-workspace/iteration-<N>/<eval-name>/`, with one directory per configuration.

1. **Run.** For each prompt, launch two runs at the same time, so their timings are comparable: one with the skill and one baseline. The baseline is no skill for a new skill (`without_skill/`), or a snapshot taken before your edits for an existing one (`old_skill/`). Give each run the task, its input files, the skill path if any, and its `outputs/` directory. Each run is one background command, started from its run directory:

   ```bash
   claude -p --output-format stream-json --verbose --no-session-persistence --strict-mcp-config \
     --disable-slash-commands --permission-mode auto --model <model> < <task file> > trace.jsonl
   ```

   `--disable-slash-commands` turns off installed skills, so the baseline cannot load the skill under test. The with-skill run reads it from the path in its task.

   Write an `eval_metadata.json` in each eval directory.
2. **Draft assertions** while the runs finish. Each one is objectively checkable and has a name that reads well in the viewer. Leave subjective qualities to the user. Save them in `eval_metadata.json` and `evals/evals.json`.
3. **Record timing.** Save `total_tokens` and `duration_ms` in the run's `timing.json`. Both come from the last line of `trace.jsonl` (`type: "result"`): `duration_ms`, and the sum of the token counts in `usage`. When that line has `is_error: true`, the run failed: rerun it instead of grading it.
4. **Grade.** Follow [agents/grader.md](agents/grader.md) and write `grading.json` in each run directory. The viewer needs the exact fields `text`, `passed`, and `evidence`. Use a script for any assertion a script can check.
5. **Aggregate**, then read the numbers with the "Analyzing Benchmark Results" section of [agents/analyzer.md](agents/analyzer.md). List each with-skill configuration before its baseline.

   ```bash
   python -m scripts.aggregate_benchmark <workspace>/iteration-N --skill-name <name>
   ```
6. **Show the user** the outputs before you revise anything, because their judgment steers the next version:

   ```bash
   python <skill-creator-path>/eval-viewer/generate_review.py <workspace>/iteration-N \
     --skill-name "<name>" --benchmark <workspace>/iteration-N/benchmark.json
   ```

   Run it in the background. From iteration 2, add `--previous-workspace <workspace>/iteration-<N-1>`. Without a display, use `--static <output.html>` and copy the downloaded `feedback.json` into the workspace. Tell the user that the Outputs tab takes their feedback, that the Benchmark tab compares the numbers, and that "Submit All Reviews" saves everything.

## 4. Improve it

Read `feedback.json` (an empty entry means the output was fine) and the traces, not only the final outputs. Then revise:

- **Generalize.** The skill will run on many other prompts, so fix the cause behind a complaint instead of adding a rule for that one example.
- **Remove what does not help.** When a trace shows wasted work, delete the instruction that caused it.
- **Explain why** instead of raising the tone.
- **Bundle repeated work.** When several runs wrote the same helper, put it in `scripts/`.

Rerun every prompt with its baseline in a new `iteration-<N+1>/`, and show the results again. Stop when the user is satisfied, the feedback is empty, or an iteration brings no real progress. Then stop the viewer.

For a stricter comparison of two versions, have an independent agent judge them blind with [agents/comparator.md](agents/comparator.md), then explain the result with [agents/analyzer.md](agents/analyzer.md).

## 5. Tune the description

Offer this once the skill works, or start here when the complaint is that it fires too often or too rarely.

1. **Write about 20 queries**, half that should trigger and half that should not, as `[{"query": "...", "should_trigger": true}]`. Make them realistic: file paths, context, casual phrasing, typos. The useful negatives are near misses that share words with the skill but need something else. Use substantial tasks, since an agent handles a one-step request without any skill.
2. **Review them with the user.** In a copy of `assets/eval_review.html`, replace `__EVAL_DATA_PLACEHOLDER__` with the JSON array (unquoted), `__SKILL_NAME_PLACEHOLDER__`, and `__SKILL_DESCRIPTION_PLACEHOLDER__`, then open it. The user's export lands in `~/Downloads/eval_set.json`; take the most recent one.
3. **Run the loop** in the background, and tell the user it takes a while:

   ```bash
   python -m scripts.run_loop --eval-set <eval_set.json> --skill-path <path-to-skill> \
     --model <model> --max-iterations 5 --verbose
   ```

   It runs through headless `claude -p`, with Claude Code's login. Pass the model the user works with (for example `claude-opus-5-6`), so the result matches real use. It keeps 40% of the queries as a held-out test, runs each query three times, and returns `best_description`, chosen on the test score.
4. **Apply** `best_description` to the frontmatter, and show the user the before, the after, and the scores.
