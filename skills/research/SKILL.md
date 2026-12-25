---
name: research
description: Investigate a question against high-trust primary sources, and save the findings as a Markdown file in the repo when they should last. Use when the user wants a topic researched, docs or API facts gathered, or reading legwork delegated to a background agent.
---

Match the effort to the question:

- **A few sources settle it**: read them yourself and answer in chat with citations. Write a file only when the user or the calling skill asks for one.
- **Broad question, or other work can continue meanwhile**: hand the job to a background agent with a fresh context. If you are already a subagent, do it yourself.

For a broad question:

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim you report back to the source that owns it. Use narrow searches, and widen only when the first look misses.
2. Write the findings to a single Markdown file, citing each claim's source.
3. Save it where the repo already keeps such notes; match the existing convention, and if there is none, put it somewhere sensible and say where.

Stop when every part of the question has an answer backed by a primary source, or is listed as unanswered with where you looked. More sources that only confirm an answer are not needed.
