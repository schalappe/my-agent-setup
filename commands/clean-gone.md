---
description: Clean up local branches deleted from remote, including worktrees, without losing unmerged or uncommitted work
allowed-tools: Bash(git branch:*), Bash(git worktree:*), Bash(git merge-base:*), Bash(git rev-parse:*), Bash(gh pr list:*), Bash(rg:*)
disable-model-invocation: true
---

# Clean Up [gone] Branches

## Context

Gone branches: !`git branch -vv | rg '\[.*: gone\]'`
Current worktrees: !`git worktree list`
Default branch: !`git rev-parse --abbrev-ref origin/HEAD`

## Task

Clean up the local branches marked as `[gone]` (deleted from remote but still exist locally). A deleted remote branch does not prove its work was merged, so delete only what is proven merged and keep the rest.

### Execution Steps

1. **Identify [gone] branches** from the context above. A `+` prefix means the branch has a worktree; `*` is the current branch: keep it and report it.

2. **For each other [gone] branch**, in this order:

   1. **Prove every commit is merged.** One of these must hold, otherwise keep the branch and its worktree:
      - `git merge-base --is-ancestor <branch> <default-branch>` exits 0.
      - Squash or rebase merge: `gh pr list --head <branch> --state merged --json number,headRefOid` lists a PR whose `headRefOid` equals `git rev-parse <branch>`.
   2. **Remove its worktree**, if any, with `git worktree remove <worktree-path>`. Never add `--force`: git refuses when the worktree has modified or untracked files. On refusal, keep the worktree and the branch.
   3. **Delete the branch** with `git branch -D <branch>` (`-d` refuses squash merges; step 1 already proved the merge).

3. **Report results**:
   - Removed worktrees and deleted branches
   - Kept branches, each with its reason (unmerged commits, uncommitted files, current branch) and the command that would delete it
   - If no [gone] branches found, report "No cleanup needed"

Execute all operations using Bash tool calls. Do not use any other tools.
