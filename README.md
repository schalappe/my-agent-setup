# My agent setup

My shared configuration for coding agents. It keeps my working preferences, reusable skills, and commands in one place.

## What's here

- `AGENTS.md` contains the global instructions I use across projects.
- `skills/` contains reusable workflows for tasks such as debugging, code review, and research.
- `commands/` contains small agent commands.
- `bin/` contains command wrappers, symlinked into `~/.local/bin` (`gh` refuses a kari-banking issue without a milestone, or without a parent unless `GH_ISSUE_NO_PARENT=1` marks it as standalone).

Project-specific rules belong in each project's own `AGENTS.md`.
