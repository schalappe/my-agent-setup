import { expect, test } from "bun:test";
import { defaultEffort, peerEnv, SAME_DEFECT_PEER } from "./peer";

const source = { HOME: "/h", PATH: "/bin", LC_ALL: "C", KARI_SLOT: "2", YOUTRACK_TOKEN: "secret", OPENAI_API_KEY: "o", ANTHROPIC_API_KEY: "a" };

test("a peer gets the basic variables and its own login, never another secret", () => {
  expect(peerEnv("claude", source)).toEqual({
    HOME: "/h", PATH: "/bin", LC_ALL: "C", KARI_SLOT: "2", ANTHROPIC_API_KEY: "a",
    PEER_BASH_GUARD_MODE: "worker", ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  });
  expect(peerEnv("codex", source)).not.toHaveProperty("ANTHROPIC_API_KEY");
});

test("--env passes a named variable and refuses an unset one", () => {
  expect(peerEnv("codex", source, ["YOUTRACK_TOKEN"]).YOUTRACK_TOKEN).toBe("secret");
  expect(() => peerEnv("codex", source, ["NOPE"])).toThrow("--env NOPE: not set");
});

test("Claude peers default to low effort, Codex peers to medium", () => {
  expect(defaultEffort("claude-opus-5-6")).toBe("low");
  expect(defaultEffort("opus")).toBe("low");
  expect(defaultEffort("gpt-6.2-sol")).toBe("medium");
  expect(SAME_DEFECT_PEER.effort).toBe("low");
});
