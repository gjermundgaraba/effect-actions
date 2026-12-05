---
name: review-findings
description: "How an agent decides what to do with review findings it receives, from a spec review, a deslop review, or bot or human comments on a pull request. Load it when findings arrive, before acting on any of them. Not for doing a review."
---

# Review findings

A finding is a claim to check against the code, not a fact or a correct suggestion. Once checked, decide by your own judgement whether we should do it. A simplification backed by evidence is taken unless you reject it on its merits: a label such as "optional", "style" or "judgment call", from the reviewer or from you, is not a reason.

When AGENTS.md's "Questions for the owner" makes a finding the owner's call, that rule holds for what this change already built too. Don't hold the merge for the owner's answer on that finding; the change itself still follows the `asking-the-owner` skill's "Reviews by a person".

Churn is not a reason to skip a finding, even when it takes a refactor, rework or a larger redesign.

Reject findings—from spec reviewers, deslop reviewers, or PR bots—that ask for a test AGENTS.md's test rule doesn't keep, or for handling of an unlikely corner case that the `architecture` skill rules out. When a finding points at a real inconsistency, prefer simplifying the design so the special case disappears—or accept the harmless outcome of the simpler design—rather than layering on another guard.

A finding that surfaces a design or architecture problem or smell (check the `architecture` skill) gets addressed: fixed in the same change when it fits there, or filed as its own issue with the `issue-tracking` skill, marked related to this one, when it is larger than the change.

In your report, say for each review what you took, what you rejected and why.
