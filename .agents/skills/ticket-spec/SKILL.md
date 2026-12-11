---
name: ticket-spec
description: "How a ticket starts: whether it needs a spec, and how to write one and get it reviewed against the owner's principles. Load it when starting a ticket, to decide whether it needs a spec, and before writing or revising one. Not for building the ticket, reviewing its code or reviewing a spec, which is the `spec-review` skill."
---

# Ticket spec

A ticket gets a reviewed spec before any code, unless it is small: the change is obvious, adds no part, state or setting, and stays out of the critical parts (principle 6 in `.agents/principles.md`), such as a one-line fix or a wording change. A small ticket goes straight to the build. Say in your report why it had no spec.

For a visual change, take a screenshot of each state it changes before your first edit, with the project's verification skill: once the code changes, the before state is gone, and the PR shows it beside the after, as `landing-a-change` says.

## Writing a spec

1. Load the `architecture` skill so the design stays clean, layered, and modular.
2. For a feature, first look for an existing path it is a variant of, such as the same kind of setting for another owner, and design the feature as an extension of the one you find. For a bug, find the root cause as the `architecture` skill says, then spec the change.
3. Choose the design by the principles in `.agents/principles.md`. For principle 2, check the design against the open issues in the tracker.
4. Write the spec as "What a spec holds" says, as a document attached to the ticket's issue in the tracker, not as a comment, and add a comment on the issue that links it.
5. Follow [Independent reviews](../../handoff.md#independent-reviews) for two spec reviewers. One loads the `spec-review` skill, the other the `long-term-review` skill. Brief each as `.agents/handoff.md`'s "A spec review brief" says: the issue, the spec and the requester's words.
6. Handle their findings with the `review-findings` skill, update the spec, and report it and its decisions to whatever started you. Then get a person's review of it as the `asking-the-owner` skill's "Reviews by a person" says, and build with their changes.

## What a spec holds

A spec is for a person who hasn't seen the code, in this order. Like the pull request in `landing-a-change`, it opens with Why and How.

- **Why:** the problem it solves, in a few lines, with a link to the issue, which holds it too. For a bug, the root cause.
- **How:** the design in its own terms, in short sections a person can read one at a time. Show a change to the architecture, such as a new part, a flow between parts or a new state, in a diagram written as text the tracker renders, such as a Mermaid block, so a person can edit it. For a picture such a diagram can't draw, generate an image and upload it to the spec. Add an example where it says more than prose, such as a message, or an input before and after.
- **Choices:** each choice the design makes, the alternative it ruled out, and the open issues it was checked against.
