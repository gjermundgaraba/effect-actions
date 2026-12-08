# Handoff

What passes between the agents that work in the repository: what a spec review brief holds, when a ticket's agent reports and in what shape, and who merges. The coordinator is whatever starts one agent session per issue and posts the project's news; a ticket's session starts its own reviewers as subagents, whose final response is their reply, and reports to whatever started it, by the route its brief gives.

## A spec review brief

The ticket's agent starts the spec reviewers as `ticket-spec` says. Each brief holds:

- the repository, and the skill it loads, `spec-review` or `long-term-review`;
- the issue's key and title, and a link to the spec;
- the files the spec changes, on origin's main;
- the requester's words, quoted, as the ticket brief gave them;
- the neighbouring tickets.

The briefs for reviews of a built branch are in `landing-a-change`.

## When to report

A ticket's agent reports to the coordinator twice: once its spec is reviewed, with the decisions it made, if it writes one; and once its PR has merged and the issue's "Done when" is met. It also reports at once when the check on the deployed service fails.

## The report

A ticket's report starts with a link to its session where the host gives one, has screenshots attached, and holds four parts:

- **Result:** what merged, with the PR link and the issue Done, what changed, and why it had no spec, if none; then each check it ran and what it showed; then what it took or rejected from each review and bot comment, and why.
- **Not done:** what it skipped, and why.
- **Where:** the merge commit on main.
- **Next:** what a person must do, and rebase notes for neighbours.

Name each choice the agent made by itself plainly, including a person's review it skipped: the coordinator lists them in its merge post for a person to veto.

A spec report holds the spec's link, the decisions the spec made, each in one line, and whose yes it waits for, or why it skipped a person's review.

## Who merges

Nothing reaches main except through a merged PR, and the ticket's agent merges its own, as `landing-a-change` says. Ship means open or update the PR.
