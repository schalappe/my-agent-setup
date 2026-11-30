# My agent setup

My shared configuration for coding agents. It keeps my working preferences, reusable skills, and commands in one place.

## What's here

- `AGENTS.md` contains the global instructions I use across projects.
- `skills/` contains reusable workflows for tasks such as debugging, code review, research, and writing ADRs.
- `commands/` contains small agent commands.
- `bin/` contains command wrappers, symlinked into `~/.local/bin` (`gh` refuses a kari-banking issue without a milestone and a parent).
- `.skill-lock.json` records installed skill sources and versions.

Project-specific rules belong in each project's own `AGENTS.md`.
