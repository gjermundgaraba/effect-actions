---
name: issue-tracking
description: "How the project's own issues are filed and kept in the tracker: where they go, what an issue holds, sub-issues and follow-ups, links, and the states a ticket moves through. Load it before filing, updating, linking or moving an issue."
---

# Issue tracking

The project's own issues are in the Linear project "effect-actions" in the gg team, key `GG`. File new ones there, and write issue keys in branches, pull requests, commits, documents and threads: a branch is `gg-<n>-<slug>` and a commit message starts with `GG-<n>:`.

## Filing

- File an issue only for work that itself changes something, such as code, docs or settings. A review, research, investigation or plan gets no issue of its own; each change it leads to gets one. A small fix, such as one sentence in AGENTS.md, needs a PR but no issue.
- Before filing, search the project's issues in every state, closed and canceled included, and read why a match closed: closing alone doesn't mean the work was done. Reuse an issue that tracks the same work instead of filing another.
- Write the problem it solves, briefly, the scope, what it depends on and "Done when", and no history.
- A ticket planned as several smaller ones gets them as sub-issues of one ordinary parent issue, not a project of its own. The parent stays open until they are done.
- Follow-up work found during or after a ticket is never a sub-issue. File it as its own issue, related to the ticket it came from, so an issue marked Done never has open sub-issues.
- When you file or update an issue, add or update its links: blocked by and blocking for work that has to land first, and related for an issue whose code or scope this one changes or is changed by. The links record the order, and "Depends on" says why. The coordinator starts tickets by these links.

## States

Leave each issue you file unassigned. When you start work on your ticket, assign it to the person driving the change: the one your brief names, by the tracker account it gives, or else the person who asked you for the change.

Set the ticket to In Progress when you start and In Review when its PR opens. Mark it Done only after confirming the merge and checking each “Done when” item against evidence. If any item remains unmet or unverified, keep the ticket open and report what remains. When closing it, link the PR and say how you verified the result.
