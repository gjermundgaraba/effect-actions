---
name: long-term-review
description: "How to review whether a change's approach is the best long-term way to reach its outcome, and propose a better shape when it isn't. Load it when asked for a long-term review of a branch or change. Not for line-level slop inside the diff, which is `deslop`, or for reviewing a spec, which is `spec-review`."
---

# Long-term review

Ask one question of the change: is this the best long-term way to reach its outcome? Judge the approach as a whole against `.agents/principles.md` and the `architecture` skill.

Propose the better approach when you see one, read beyond the diff for the code the change should build on, and ask for more code when the better shape needs it, such as the primitive or the refactor the change avoided.

## What to look for

- Are we building a solid, elegant and simple primitive, or building on one?
- Would a different approach need much less code?
- Does the change build a part or feature the outcome doesn't need?
- Are we taking shortcuts to avoid churn, such as bolting onto the old shape, keeping a compatibility path, or skipping the refactor principle 5 allows?
- Read the open issues in the tracker yourself: does the shape make them easier, or force a redesign for one of them?
- What existing code or text could this change let us delete elsewhere?
- Does it extend a path the codebase already has, or build a parallel one beside it?

## What you report

Each finding also says why the better way wins over time. When the approach is already the best you can find, say so and why.
