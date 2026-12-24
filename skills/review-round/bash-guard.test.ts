import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCommand, checkRead } from "./bash-guard";

describe("bash-guard", () => {
  test("blocks chained file inspection and git grep in worker mode", () => {
    expect(checkCommand("git status && cat backend/Foo.java", "worker")).toContain("Blocked");
    expect(checkCommand("ls -la && sed -n '84,420p' EarlyRepaymentFamilyFixture.java", "worker")).toContain("Blocked");
    expect(checkCommand("cd backend && rg -n 'LoanTransaction' src/", "worker")).toContain("Blocked");
    expect(checkCommand("git grep -n 'Waiv' backend/fineract-loan/", "worker")).toContain("Grep");
    expect(checkCommand("git -C backend grep -n 'foo'", "worker")).toContain("Grep");
    expect(checkCommand("git grep -n 'Waiv' backend/", "conductor")).toBeNull();
  });

  test("allows build pipelines and targeted log inspection (including tail | grep) in worker mode", () => {
    expect(checkCommand("set -o pipefail; ./gradlew :fineract-loan:test --tests '*FooTest' 2>&1 | tail -n 80", "worker")).toBeNull();
    expect(checkCommand("grep -n -C 5 'FAILURE' /tmp/test.log | head -n 80", "worker")).toBeNull();
    expect(checkCommand("tail -n 12 /tmp/fix2843-c.log | grep -aE 'BUILD|tests|SUCCESS'", "worker")).toBeNull();
    expect(checkCommand("./gradlew :fineract-loan:test > /tmp/t1.log 2>&1; echo $?; tail -n 20 /tmp/t1.log | grep -E 'BUILD|FAIL'", "worker")).toBeNull();
    expect(checkCommand("git diff --stat", "worker")).toBeNull();
  });

  test("allows a private Gradle daemon, blocks polling loops and exit-masking pipes in both modes", () => {
    expect(checkCommand("GRADLE_OPTS=-Dorg.gradle.daemon=false ./gradlew test --no-daemon", "conductor")).toBeNull();
    expect(checkCommand("while true; do sleep 10; done", "conductor")).toContain("Blocked");
    expect(checkCommand("bun $gate verify-fast 1 -- 'cd backend && ./gradlew test' 2>&1 | tail -8", "conductor")).toContain("pipefail");
    expect(checkCommand("./scripts/gates.sh --since origin/develop 2>&1 | tail -n 40", "conductor")).toContain("pipefail");
    expect(checkCommand("./gradlew :fineract-loan:test 2>&1 | tail -n 50", "worker")).toContain("pipefail");
    expect(checkCommand("set -o pipefail; bun $gate verify-fast 1 -- 'cd backend && ./gradlew test' 2>&1 | tail -8", "conductor")).toBeNull();
    expect(checkCommand("bun $gate verify-fast 1 -- 'cd backend && ./gradlew test'", "conductor")).toBeNull();
  });

  test.each([
    "./gradlew test 2>&1 | grep FAIL",
    "./gradlew test | tee out.log",
    "./gradlew test || true",
    "bun $g exec 2 -- 'cd backend && ./scripts/gates.sh' 2>&1 | tail -n 4",
    "./gradlew test | tail; echo $?; bun install | tail; echo ${PIPESTATUS[0]}",
    "(cd backend && ./gradlew test) | tail",
    "bash -c './gradlew test' | tail",
    "for i in 1 2 3; do\n  sleep 5\n  gh pr checks\ndone",
    "sleep 5; gh pr checks",
    "sleep 1m",
    "nohup ./serve.sh > out.log 2>&1 &",
  ])("blocks in both modes: %s", (line) => {
    expect(checkCommand(line, "conductor")).toContain("Blocked");
    expect(checkCommand(line, "worker")).toContain("Blocked");
  });

  test.each([
    "grep -n x backend/scripts/gates.sh | head -20",
    "git log --oneline -- backend/gradlew | head",
    "./gradlew test && git log | head",
    "set -euo pipefail; ./gradlew test | tail",
    "./gradlew test | tail; echo EXIT ${PIPESTATUS[0]}",
    "scripts/gates.sh --dry-run | grep PostgreSQL",
    "git commit -m 'never run while true; do sleep 5; done'",
    "for f in a b; do echo $f; done; sleep 2",
    "nohup ./serve.sh > out.log 2>&1",
  ])("allows for the conductor: %s", (line) => expect(checkCommand(line, "conductor")).toBeNull());

  test.each([
    "cat Foo.java | jq .",
    "cat Foo.java # git",
    "(cat Foo.java)",
    "timeout 5 cat Foo.java",
    "tail -500 Foo.java",
    "awk '{print}' Foo.java",
    "less Foo.java",
    "ls | xargs cat",
    "sed -i s/a/b/ Foo.java",
    "python3 -c \"print(open('a').read())\"",
    "python3 <<'EOF'\nopen('a', 'w')\nEOF",
  ])("blocks for a worker: %s", (line) => expect(checkCommand(line, "worker")).toContain("Blocked"));

  test.each([
    "git log --oneline | head -20",
    "git show HEAD:Foo.java | sed -n '1,20p'",
    "kill $(cat server.pid)",
    "gh pr comment 1 --body \"$(cat <<'EOF'\nuse cat Foo.java\nEOF\n)\"",
    "git commit -m 'cat Foo.java'",
  ])("allows for a worker: %s", (line) => expect(checkCommand(line, "worker")).toBeNull());

  test("refuses an unreadable hook input", () => {
    const run = (input: string) =>
      Bun.spawnSync(["bun", join(import.meta.dir, "bash-guard.ts")], { stdin: Buffer.from(input) }).exitCode;
    expect(run("nope")).toBe(2);
    expect(run('{"tool_name":"Bash","tool_input":{"command":"ls"}}')).toBe(0);
  });

  test("blocks unbounded Read on tool-results, .log, and large files in worker mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "read-guard-"));
    try {
      const bigFile = join(dir, "BigTest.java");
      writeFileSync(bigFile, "line\n".repeat(6000));
      const smallFile = join(dir, "Small.java");
      writeFileSync(smallFile, "class Small {}\n");

      expect(checkRead({ file_path: "/home/ubuntu/.claude/projects/x/tool-results/abc.txt" }, "worker")).toContain("Blocked");
      expect(checkRead({ file_path: "/home/ubuntu/.claude/projects/x/tool-results/abc.txt", offset: 1, limit: 100 }, "worker")).toBeNull();
      expect(checkRead({ file_path: "/tmp/build.log" }, "worker")).toContain("Blocked");
      expect(checkRead({ file_path: bigFile }, "worker")).toContain("Blocked");
      expect(checkRead({ file_path: bigFile, offset: 1, limit: 400 }, "worker")).toContain("Blocked");
      expect(checkRead({ file_path: bigFile, offset: 100, limit: 200 }, "worker")).toBeNull();
      expect(checkRead({ file_path: smallFile }, "worker")).toBeNull();
      expect(checkRead({ file_path: bigFile }, "conductor")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
