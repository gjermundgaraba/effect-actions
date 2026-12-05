---
name: no-comments
description: "Strip code comments down to what AGENTS.md's comment rule keeps: spawn Comment Sicko, fix accepted findings, and offer encodings for claimed constraints. Use when asked to remove comments from a diff or files, and for landing-a-change's comment pass."
license: MIT
metadata:
  upstream-source: "https://github.com/cursor/plugins"
  upstream-path: "pstack/skills/no-comments/"
  upstream-revision: "2f87c854fe3e2fcda44ca86b46ede35aad3c46b7"
  upstream-relationship: "adapted"
  upstream-license: "MIT"
  upstream-license-file: "LICENSE"
  upstream-baseline-kind: "recorded"
  upstream-sicko-source: "https://github.com/cursor/plugins"
  upstream-sicko-path: "pstack/agents/comment-sicko.md"
  upstream-sicko-revision: "2f87c854fe3e2fcda44ca86b46ede35aad3c46b7"
  upstream-sicko-relationship: "adapted"
  upstream-sicko-license: "MIT"
  upstream-sicko-license-file: "LICENSE"
  upstream-sicko-baseline-kind: "recorded"
  upstream-why-source: "https://github.com/cursor/plugins"
  upstream-why-path: "pstack/skills/why/"
  upstream-why-revision: "2f87c854fe3e2fcda44ca86b46ede35aad3c46b7"
  upstream-why-relationship: "adapted"
  upstream-why-license: "MIT"
  upstream-why-license-file: "LICENSE"
  upstream-why-baseline-kind: "recorded"
  upstream-architect-source: "https://github.com/cursor/plugins"
  upstream-architect-path: "pstack/skills/architect/"
  upstream-architect-revision: "2f87c854fe3e2fcda44ca86b46ede35aad3c46b7"
  upstream-architect-relationship: "adapted"
  upstream-architect-license: "MIT"
  upstream-architect-license-file: "LICENSE"
  upstream-architect-baseline-kind: "recorded"
  upstream-clanker-stuff-source: "https://github.com/gjermundgaraba/clanker-stuff"
  upstream-clanker-stuff-path: "skills/no-comments/"
  upstream-clanker-stuff-revision: "b121a5d825981417c3e5f9a7a9ddbfe6e67ef635"
  upstream-clanker-stuff-relationship: "adapted"
  upstream-clanker-stuff-license: "MIT"
  upstream-clanker-stuff-baseline-kind: "recorded"
---

# No comments

Spawn Comment Sicko. Act on accepted findings.

Defer to Comment Sicko's fresh perspective.

## Scope

Use the caller's files or diff, else the branch's committed diff against the base branch, default `main`. A diff's scope is every comment on a declaration or block it adds, moves or changes, whether the comment is new, moved or old.

## Steps

1. Start on a clean working tree, so `git diff` shows only the subagent's edits; if it isn't clean, stop and ask the caller to commit first. Invoking this skill is a request to delegate the review, so spawn a subagent for it and never follow `references/comment-sicko.md` yourself. Use the host's subagent tool that can edit files and starts without this conversation's history, such as a new agent rather than a fork in Claude Code, or `spawn_agent` with `fork_turns: "none"` in Codex. Brief it with `Read <path> and follow it.`, where `<path>` is the absolute path of `references/comment-sicko.md` in this skill's folder, pass the scope as this skill's Scope section defines it, with a diff's base and its paths relative to the repository root, and do not restate its rules. If the host cannot spawn a subagent, stop and fail `/no-comments`.
2. Inspect its report and its edits with `git diff`. Reject application-code edits, scope escapes, exception-protected deletions, misstated `MUST KILL` reasons, and flags that treat kept intentional code as guilty. Reshape flags on our-code surprises stay actionable. Do not restore those comments. A keep survives only with proof that a keep-list exception applies. Audit missed scoped lint and type-checker suppressions. Correctness or safety suppressions stay actionable `MUST KILL`s, except one AGENTS.md's comment rule keeps. Restore deletions only with exact exceptions and scoped proof. Before accepting thin `IMPORTANT` or `do not remove` kills or keeps, trace their symbol or trace their rationale per [references/rationale.md](references/rationale.md). If a kill is ambiguous, do not restore. If a keep is refuted or still ambiguous, delete it. Undo each edit you reject.
3. Fix trivial accepted flags directly by deleting a dead path, dropping a parameter, or using the real API. If any fix needs a shape, sketch it once for the accepted set and surrounding code. Trace every system the change touches, then sketch two different shapes (types, signatures, module boundaries) and pick the one the `architecture` skill favours. Stop at the sketch. The sketch shapes. Step 4 implements.
4. Fix the root cause as the `architecture` skill says, without leaving the scope: where that fix reaches beyond it, land the smallest in-scope fix and report the rest open. Remove every named workaround.
5. Constraint comments say `do not remove`, `do not change wording`, or `talk to X before changing`. Leave keeps about things we cannot change. Offer the cheapest in-scope type, runtime, test, or CI lint. Wait for interactive approval. Unattended runs require caller pre-approval. If approved, encode then delete. Otherwise delete, report the constraint open, and sketch out-of-scope work.
6. Report the deletion count, restored comments, design sketch, fixes, encoding offers, encodings, unenforced constraints, and other open work.
