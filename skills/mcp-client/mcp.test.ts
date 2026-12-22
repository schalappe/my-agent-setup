import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Answers every request with the environment it received, as one text block.
const SERVER = `
for await (const line of console) {
  const { id } = JSON.parse(line);
  if (id === undefined) continue;
  const content = [{ type: "text", text: JSON.stringify(process.env) }];
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { supportedVersions: ["2026-07-28"], capabilities: {}, content } }));
}`;

function call(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-test-"));
  try {
    writeFileSync(join(dir, "server.ts"), SERVER);
    const config = { mcpServers: { echo: { command: process.execPath, args: [join(dir, "server.ts")], env: { NAMED: "${MCP_TEST_NAMED}", FALLBACK: "${MCP_TEST_UNSET:-x}" } } } };
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify(config));
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "mcp.ts"), "call", "echo", "env"], {
      env: { ...process.env, ...env, MCP_CONFIG: join(dir, ".mcp.json"), MCP_TIMEOUT: "10" },
    });
    return { exit: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a server receives its env block, expanded, but no other session variable", () => {
  const { exit, out, err } = call({ MCP_TEST_NAMED: "ok", MCP_TEST_SECRET: "leak" });
  expect(err).toBe("");
  expect(exit).toBe(0);
  const env = JSON.parse(out);
  expect(env).toMatchObject({ NAMED: "ok", FALLBACK: "x", PATH: process.env.PATH! });
  expect(env).not.toHaveProperty("MCP_TEST_SECRET");
});

test("an unset variable without a default stops the run", () => {
  const { exit, err } = call({});
  expect(exit).toBe(1);
  expect(err).toContain("MCP_TEST_NAMED");
});
