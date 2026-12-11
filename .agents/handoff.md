# Handoff

The coordinator starts a session per issue. Report to it by the route in your brief. Follow the limits in [AGENTS.md](../AGENTS.md#working-safely-and-validating) on commits, pushes and merges.

## A spec review brief

The ticket's agent starts the spec reviewers as `ticket-spec` says. Each brief holds:

- the repository, and the skill it loads, `spec-review` or `long-term-review`;
- the issue's key and title, and a link to the spec;
- the files the spec changes and the target branch;
- the requester's words, quoted, as the ticket brief gave them;
- the neighbouring tickets.

The briefs for reviews of a built branch are in `landing-a-change`.

## Independent reviews

Run independent reviews in parallel when possible, or in batches as capacity allows. If a required reviewer is unavailable, continue the checks you can run, say which review is pending and ask before substituting another approach. Keep the step that needs that review pending.

## When to report

Report a reviewed spec and its decisions, then report when you reach the requested outcome. Flag a blocker as soon as someone can help. For a PR request, report the open PR. For a merge request, report the confirmed merge and the issue status from `issue-tracking`, including any unmet acceptance criteria.

## The report

Link the session when available. Attach screenshots for visual changes. Include the parts that apply.

- **Result:** What changed, the PR link and issue status when available, why a spec was skipped, what each check showed, and which findings you accepted or rejected and why.
- **Not done:** What you skipped and why.
- **Where:** The merge commit once confirmed.
- **Next:** What a person must do and any rebase notes for neighbours.

Name each choice the agent made by itself plainly, including a person's review it skipped: the coordinator lists them in its merge post for a person to veto.

A spec report holds the spec's link, the decisions the spec made, each in one line, and whose yes it waits for, or why it skipped a person's review.
