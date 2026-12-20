import { describe, expect, test } from "bun:test";
import { checkCommand } from "./bash-guard";

describe("bash-guard", () => {
  test("blocks chained file inspection with git/ls in worker mode", () => {
    expect(checkCommand("git status && cat backend/Foo.java", "worker")).toContain("Blocked");
    expect(checkCommand("ls -la && sed -n '84,420p' EarlyRepaymentFamilyFixture.java", "worker")).toContain("Blocked");
    expect(checkCommand("cd backend && rg -n 'LoanTransaction' src/", "worker")).toContain("Blocked");
  });

  test("allows build pipelines and targeted log inspection in worker mode", () => {
    expect(checkCommand("./gradlew :fineract-loan:test --tests '*FooTest' 2>&1 | tail -n 80", "worker")).toBeNull();
    expect(checkCommand("grep -n -C 5 'FAILURE' /tmp/test.log | head -n 80", "worker")).toBeNull();
    expect(checkCommand("git diff --stat", "worker")).toBeNull();
  });

  test("blocks gradle daemon=false and polling loops in both modes", () => {
    expect(checkCommand("./gradlew test --no-daemon", "conductor")).toContain("Blocked");
    expect(checkCommand("while true; do sleep 10; done", "conductor")).toContain("Blocked");
  });
});
