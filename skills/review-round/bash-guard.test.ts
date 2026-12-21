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

  test("blocks gradle daemon=false, polling loops, and exit-masking pipes in both modes", () => {
    expect(checkCommand("./gradlew test --no-daemon", "conductor")).toContain("Blocked");
    expect(checkCommand("while true; do sleep 10; done", "conductor")).toContain("Blocked");
    expect(checkCommand("bun $gate verify-fast 1 -- 'cd backend && ./gradlew test' 2>&1 | tail -8", "conductor")).toContain("pipefail");
    expect(checkCommand("./scripts/gates.sh --since origin/develop 2>&1 | tail -n 40", "conductor")).toContain("pipefail");
    expect(checkCommand("./gradlew :fineract-loan:test 2>&1 | tail -n 50", "worker")).toContain("pipefail");
    expect(checkCommand("set -o pipefail; bun $gate verify-fast 1 -- 'cd backend && ./gradlew test' 2>&1 | tail -8", "conductor")).toBeNull();
    expect(checkCommand("bun $gate verify-fast 1 -- 'cd backend && ./gradlew test'", "conductor")).toBeNull();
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
