---
name: landing-a-change
description: "The order a change follows from finished code to a merged pull request: a no-comments pass, verify, push, the review subagents, the PR, a person's review, the bot review loop and merging once it is fully ready. Load it once a change is built, when told to ship, and for \"Ready to merge\" when a PR you own gets new comments."
---

# Landing a change

Load the `review-findings` skill with this one.

## The order

1. Commit the change and run the `no-comments` skill on the branch. This step pre-approves encoding each constraint comment as the cheapest in-scope type, runtime check, test or lint rule. Commit what you accept.
2. Run the verify command AGENTS.md names, then check the change by hand with the project's verification skill, end to end where the skill can run it. Say in your report what you ran and what you could not run. When the project has no verification skill yet, write one with the `create-verification-skill` skill; when the skill no longer matches the app, fix it with `maintain-verification-skill`.
3. Push the branch.
4. Start a subagent to review the pushed branch. Its prompt is the text below, word for word, with SCOPE/DIFF replaced by the repository and the branch and OUTCOME by the issue's "Done when", or the requester's outcome when there is no issue, followed only by the requester's words, quoted:

   > Use the deslop and architecture skills to review SCOPE/DIFF for correctness and worthwhile simplifications in code and architecture. The change exists to reach this outcome: OUTCOME. Judge the branch against that outcome, not against its own mechanism, and question every part of it: could it reach the outcome with fewer pieces? Identify concrete opportunities to improve maintainability, reduce hand-rolled solutions, cut special handling for unlikely corner cases, and remove product or code constraints that are unnecessarily restrictive (including agent behavior better left to prompts or skills). Do not assume all requirements and special cases need to be maintained, especially if removing them opens up opportunities. Do not edit files.

   Unless the change is small as `ticket-spec` says, start a second subagent in the same turn, so both run at once, with this prompt, filled the same way and followed by the spec's link when there is one and the requester's words, quoted:

   > Use the long-term-review and architecture skills to review SCOPE/DIFF. The change exists to reach this outcome: OUTCOME. Do not edit files.

5. Handle their findings with the `review-findings` skill, and push again.
6. Open the PR as "The pull request" says, set the issue In Review as `issue-tracking` says, and ask for a person's review of the PR as the `asking-the-owner` skill's "Reviews by a person" says. An approval on the PR counts as their yes. Wait for the PR's checks, comments and that review, with whatever your host offers to wake you on them.

When a PR was opened without steps 1 to 5, run them now. New comments on a PR don't restart them: handle those as "Ready to merge" says.

## The pull request

The title says in plain words what changes for the people who use the project. The description is for a reviewer who hasn't seen the ticket, in this order:

- **Why:** the problem or request the change answers, with a link to the issue or spec.
- **How:** the approach in a few lines, in the design's own terms, not a list of files.
- **Database:** each change to a database's schema or stored data, with the reason for it. Leave it out when no database changes.
- **Watch for:** each thing a reviewer must know before merging, such as a breaking change, a behaviour that changes, a migration, a choice you made by yourself, or a check you could not run. Leave it out when there is none.
- **Proof:** each check from step 2 with the result that settles it, such as the command and its decisive output, or what the end-to-end run did and showed. When users can see the change, show it: each state it changes as one row of a table with the columns State, Before and After, so the two screenshots sit side by side, and a recording from the run in step 2 of each interaction it changes, such as a dialog opening, a form refusing input or a page scrolling.

The before screenshots are the ones `ticket-spec` has you take before your first edit. If you have none, run the base commit in a git worktree beside your branch and take them there. Leave a before out only for a state that is new, or when the base won't run, and say why in its Before cell.

Stop each recording before the browser or app closes, or the file can be empty, and convert it to an H.264 MP4 with ffmpeg. Look at every file before it leaves your machine, each recording as ffmpeg frame strips that cover all of it, since an image viewer shows only a video's first frame. No key, token, cookie, connection string or personal data may show in it, nor in the text: crop it, re-record it, or leave it out and say why.

Upload the files with `--attach` on `gh pr create` or `gh pr edit`, run with the classic `repo`-scope token AGENTS.md names, so GitHub shows images inline and plays video. Write each file in the description as `![<state>](./<file>)`, a recording alone in its paragraph: `gh` replaces only those, so check with `gh pr view --json body` that no local path is left.

Without such a token, push the files in a commit no branch holds to `refs/evidence/<branch>`, on top of it when it exists, embed images by their `blob/<commit>/<file>?raw=true` URL, and for a recording embed a GIF of it and link the MP4.

When a later push changes what the description says, update it.

## Ready to merge

A PR is fully ready once every CI check on its head commit is green or skipped, every bot and human comment is fixed or answered, a person has said yes to it unless step 6 skipped the review, and it merges cleanly with the latest main.

- Merge or rebase main into the PR only when it conflicts: each push costs a full CI run.
- Keep the bot loop short. Handle the bots' comments with the `review-findings` skill in one push, and answer each one you don't act on, on the PR, with a reason. Don't wait for the bots to review again or resolve their comments. When a later bot round names a real bug or a design problem, fix it; answer anything else and merge.
- Human comments always get fixed or answered.

Merge it once it is fully ready. Merging may only add it to a merge queue: it has merged once it is on main, and when the queue drops it, fix why and queue it again. Then check the deploy with the project's live-check skill if it has one; that skill says how to tell the change is live, since a check before the rollout sees the old version, and how to tell the service is healthy. Check first that the service is healthy since the deploy, then that the change works the way its users use it. Set the issue Done once the PR merges, or, when the project has a live-check skill, once that check passes. Report as `.agents/handoff.md` says.
