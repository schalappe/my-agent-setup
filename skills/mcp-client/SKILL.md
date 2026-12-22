---
name: mcp-client
description: "Use when the user explicitly asks to go through an MCP server (says \"MCP\" or names a server from the project's .mcp.json: \"use the WhatsApp MCP\", \"utilise le MCP X\") and the session has no native tools for it. Handles stdio servers only. Not for requests that never mention MCP, nor for building or configuring MCP servers."
compatibility: Requires bun. Only stdio MCP servers are supported.
---

# MCP Client

Drive any stdio MCP server declared in `.mcp.json` (looked up from cwd upward, or `$MCP_CONFIG`). Each invocation spawns the server, negotiates the protocol (MCP 2026-07-28, or the 2025-11-25 handshake for older servers), runs one request, and exits.

## Usage

```bash
bun run "$SKILL_DIR/mcp.ts" servers                      # list configured servers
bun run "$SKILL_DIR/mcp.ts" tools <server>               # list a server's tools + schemas
bun run "$SKILL_DIR/mcp.ts" call <server> <tool> '<json-args>'
```

`$SKILL_DIR` is this skill's directory (dirname of this SKILL.md). Use the absolute path in commands.

Example:

```bash
bun run ~/.agents/skills/mcp-client/mcp.ts call whatsapp-readonly list_chats '{"limit": 10}'
```

## Workflow

1. Run `servers` to see what is configured (skip if the user named the server and you know it exists).
2. Run `tools <server>` once to learn tool names and input schemas.
3. Run `call` with JSON arguments matching the schema. Omit the JSON for tools without required params.

## Images

Image content is decoded into a temporary directory. The command prints each saved file path so image-capable tools can read it:

```text
[image image/png] /tmp/mcp-images-XXXXXX/image-1.png
```

## Notes

- A server receives only basic variables (`HOME`, `PATH`, `LANG`...) plus its `env` block. When it fails for a missing token, declare the token there as `"NAME": "${NAME}"`; `${NAME:-default}` also works. An unset variable without a default stops the run.
- Each call restarts the server (a few seconds overhead); batch what you need per call when the tool supports it.
- `MCP_TIMEOUT` (seconds, default 60) caps each invocation.
- `MCP_PROBE_TIMEOUT` (seconds, default 10) is how long a server may stay silent on `server/discover` before it is treated as an older one.
- A tool that needs input from the user (elicitation, `resultType: "input_required"`) fails with an error: this client declares no capabilities.
- Tool and protocol errors print to stderr and exit non-zero; server stderr is shown on timeout.
- Only `"type": "stdio"` servers are supported; HTTP/SSE servers are rejected.
