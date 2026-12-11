---
name: no-comments
description: "Strip code comments down to what AGENTS.md's comment rule keeps: get an independent comment pass, fix accepted findings and preserve constraints. Use when asked to remove comments from a diff or files, and for landing-a-change's comment pass."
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

Delegate the comment edits to an independent agent. Check its edits against the comment rule in AGENTS.md.

## Scope

Use the caller's files or diff. Otherwise use the branch's committed diff against the intended base, defaulting to `origin/main`. A diff's scope is every comment on a declaration or block it adds, moves or changes, whether the comment is new, moved or old.

## Steps

1. Use a clean working tree so you can isolate the editing agent's changes. If the tree is dirty, work in an isolated copy with the relevant uncommitted changes as its baseline. Apply only accepted edits back to the original files, preserving concurrent work. Spawn an editing subagent without this conversation's history. Give it the absolute path to `references/comment-sicko.md` and the scope above, including the diff base and repository-relative paths. Ask it to read and follow that file. If you cannot run this independent pass, follow [Independent reviews](../../handoff.md#independent-reviews) and leave the pass pending.
2. Inspect the report and `git diff`. Reject out-of-scope edits, changes to application code and deletions protected by AGENTS.md. Check lint and type suppressions against the allowed exceptions. Trace disputed claims through the code and [rationale](references/rationale.md) before accepting a deletion. Undo only the agent's rejected edits.
3. Check each `MUST KILL` flag against the evidence. Fix the root cause in scope with the `architecture` skill. Report any work that would exceed the scope.
4. For a real constraint that code can enforce, offer the cheapest in-scope type, runtime check, test or lint rule. Use existing approval when it covers that change. Otherwise ask before encoding it. Keep the constraint comment until the replacement is verified.
5. Report the deletion count, restored comments, fixes and unresolved constraints.
