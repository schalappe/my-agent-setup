import { describe, expect, test } from "bun:test";
import {
  buildColdReadPrompt,
  extractBackRefs,
  extractCodeFiles,
  extractProseBlockers,
  findConcurrentEdits,
  formatIssueMarkdown,
  parseArgs,
  validateApplyPlan,
} from "./check-coherence";

describe("parseArgs", () => {
  test("enables scanAllReady automatically when --draft is passed unless --batch-only", () => {
    const withDraft = parseArgs(["org/repo", "10", "--draft", "10:/tmp/d.md"], () => "# draft");
    expect(withDraft.scanAllReady).toBe(true);
    expect(withDraft.drafts.get(10)).toBe("# draft");

    const batchOnly = parseArgs(["org/repo", "10", "--draft", "10:/tmp/d.md", "--batch-only"], () => "# draft");
    expect(batchOnly.scanAllReady).toBe(false);

    const noDraft = parseArgs(["org/repo", "10"]);
    expect(noDraft.scanAllReady).toBe(false);
  });

  test("parses --fetch, --write-prompts, --base, --apply, and --dry-run", () => {
    const parsed = parseArgs([
      "org/repo",
      "#42",
      "43",
      "--fetch",
      "/tmp/out",
      "--write-prompts",
      "/tmp/prompts",
      "--base",
      "abc1234",
      "--apply",
      "/tmp/plan.json",
      "--check-snapshot",
      "/tmp/snap.json",
      "--dry-run",
    ]);
    expect(parsed.repo).toBe("org/repo");
    expect(parsed.roots).toEqual([42, 43]);
    expect(parsed.fetchDir).toBe("/tmp/out");
    expect(parsed.writePromptsDir).toBe("/tmp/prompts");
    expect(parsed.baseCommit).toBe("abc1234");
    expect(parsed.applyPath).toBe("/tmp/plan.json");
    expect(parsed.snapshotPath).toBe("/tmp/snap.json");
    expect(parsed.dryRun).toBe(true);
  });
});

describe("extractors", () => {
  test("extractCodeFiles scans Scout map section and drops ignored hubs", () => {
    const body = `## Problem\nTouches FooService.java.\n\n## Scout map (base abc, 2026-12-09)\n- LoanService.java\n- index.ts\n- 0042_add_col.sql\n- 123.java\n\n## Notes\nOtherFile.java`;
    const files = extractCodeFiles(body);
    expect([...files].sort()).toEqual(["0042_add_col.sql", "LoanService.java"]);
  });

  test("extractProseBlockers catches English and French phrasing", () => {
    const blockers = extractProseBlockers("Blocked by #12, #13 and #14. Aussi bloqué par #20 et #21.");
    expect([...blockers].sort((a, b) => a - b)).toEqual([12, 13, 14, 20, 21]);
  });

  test("extractBackRefs catches rule delegation", () => {
    const refs = extractBackRefs("Use the same rule as #99 and comme dans #100.");
    expect(refs).toEqual(["same rule as #99", "comme dans #100"]);
  });
});

describe("concurrent edit guard & prompts & formatting", () => {
  test("findConcurrentEdits flags only moved timestamps", () => {
    const prev = { "1": "2026-12-09T10:00:00Z", "2": "2026-12-09T10:00:00Z" };
    const live = new Map([
      [1, { updated_at: "2026-12-09T10:00:00Z" }],
      [2, { updated_at: "2026-12-09T10:05:00Z" }],
    ]);
    const errs = findConcurrentEdits(prev, live);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("[CONCURRENT_EDIT] #2");
  });

  test("buildColdReadPrompt embeds base commit, brief, and draft body", () => {
    const prompt = buildColdReadPrompt(2275, "## Goal\nFix accrual.", "a1b2c3d");
    expect(prompt).toContain("# Cold Read — Issue #2275");
    expect(prompt).toContain("Base commit: `a1b2c3d`");
    expect(prompt).toContain("CLEAN: 0 blockers");
    expect(prompt).toContain("## Goal\nFix accrual.");
  });

  test("formatIssueMarkdown includes metadata, edges, body, and comments", () => {
    const md = formatIssueMarkdown(
      {
        id: 999,
        number: 42,
        title: "Fix lock order",
        state: "open",
        body: "Original report",
        updated_at: "2026-12-09T10:00:00Z",
        labels: [{ name: "bug" }],
      },
      [{ id: 1, user: { login: "alice" }, created_at: "2026-12-09T11:00:00Z", body: "Repro attached" }],
      [10],
      [50],
      [],
    );
    expect(md).toContain("# #42: Fix lock order");
    expect(md).toContain("**Blocked by (open)**: #10");
    expect(md).toContain("**Blocking (open)**: #50");
    expect(md).toContain("### alice (2026-12-09T11:00:00Z)");
    expect(md).toContain("Repro attached");
  });

  test("validateApplyPlan checks required fields and bodyFile existence", () => {
    const ok = validateApplyPlan(
      { actions: [{ number: 12, bodyFile: "/tmp/draft-12.md", addLabels: ["ready-for-agent"] }] },
      (p) => p === "/tmp/draft-12.md",
    );
    expect(ok).toEqual([]);

    const bad = validateApplyPlan(
      {
        actions: [{ number: 12, bodyFile: "/tmp/missing.md" }],
        createChildren: [{ parent: 0, title: "", bodyFile: "/tmp/no.md" }],
      },
      () => false,
    );
    expect(bad.length).toBe(4);
  });
});
