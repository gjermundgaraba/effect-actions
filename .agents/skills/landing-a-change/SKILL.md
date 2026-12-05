---
name: landing-a-change
description: "The order a change follows from finished code to a merged pull request: a no-comments pass, verify, push, a deslop review, the PR, a person's review, the bot review loop and merging once it is fully ready. Load it once a change is built, when told to ship, and for \"Ready to merge\" when a PR you own gets new comments."
---

# Landing a change

Load the `review-findings` skill with this one.

## The order

1. Commit the change and run the `no-comments` skill on the branch. This step pre-approves encoding each constraint comment as the cheapest in-scope type, runtime check, test or lint rule. Commit what you accept.
2. Run the verify command AGENTS.md names, then check the change by hand with the project's verification skill, end to end where the skill can run it. Say in your report what you ran and what you could not run. When the project has no verification skill yet, write one with the `create-verification-skill` skill; when the skill no longer matches the app, fix it with `maintain-verification-skill`.
3. Push the branch.
4. Start a subagent to review the pushed branch. Its prompt is the text below, word for word, with SCOPE/DIFF replaced by the repository and the branch and OUTCOME by the issue's "Done when", or the requester's outcome when there is no issue, followed only by the requester's words, quoted:

   > Use the deslop and architecture skills to review SCOPE/DIFF for correctness and worthwhile simplifications in code and architecture. The change exists to reach this outcome: OUTCOME. Judge the branch against that outcome, not against its own mechanism, and question every part of it: could less reach the outcome, by dropping pieces, or with no code at all, such as a setting in config, the tracker or a platform? Identify concrete opportunities to improve maintainability, reduce hand-rolled solutions, cut special handling for unlikely corner cases, and remove product or code constraints that are unnecessarily restrictive (including agent behavior better left to prompts or skills). Do not assume all requirements and special cases need to be maintained, especially if removing them opens up opportunities. Do not edit files.

5. Handle its findings with the `review-findings` skill, and push again.
6. Open the PR as "The pull request" says, set the issue In Review as `issue-tracking` says, and ask for a person's review of the PR as the `asking-the-owner` skill's "Reviews by a person" says. An approval on the PR counts as their yes. Wait for the PR's checks, comments and that review, with whatever your host offers to wake you on them.

When a PR was opened without steps 1 to 5, run them now. New comments on a PR don't restart them: handle those as "Ready to merge" says.

## The pull request

The title says in plain words what changes for the people who use the project. The description is for a reviewer who hasn't seen the ticket, in this order:

- **Why:** the problem or request the change answers, with a link to the issue or spec.
- **How:** the approach in a few lines, in the design's own terms, not a list of files.
- **Watch for:** each thing a reviewer must know before merging, such as a breaking change, a behaviour that changes, a migration, a choice you made by yourself, or a check you could not run. Leave it out when there is none.
- **Proof:** each check from step 2 with the result that settles it, such as the command and its decisive output, or what the end-to-end run did and showed. When users can see the change, show it: a before and an after screenshot of each state it changes, and a recording of it whenever you can capture one.

Embed images so the PR shows them: commit them in a commit that no branch holds, on top of the ref `refs/evidence/<branch>` when it exists, push that commit to the ref, and embed each as `![<state>](https://github.com/<owner>/<repo>/blob/<commit>/<file>?raw=true)`. Images and GIFs show inline; link a video. Inspect each file before you push it: no key, token, cookie, connection string or personal data may show in it, nor in the text. Crop it, or leave it out and say why.

When a later push changes what the description says, update it.

## Ready to merge

A PR is fully ready once every CI check on its head commit is green or skipped, every bot and human comment is fixed or answered, a person has said yes to it unless step 6 skipped the review, and it merges cleanly with the latest main.

- Merge or rebase main into the PR only when it conflicts: each push costs a full CI run.
- Keep the bot loop short. Handle the bots' comments with the `review-findings` skill in one push, and answer each one you don't act on, on the PR, with a reason. Don't wait for the bots to review again or resolve their comments. When a later bot round names a real bug or a design problem, fix it; answer anything else and merge.
- Human comments always get fixed or answered.

Merge it once it is fully ready. Then check the deploy with the project's live-check skill if it has one; that skill says how to tell the change is live, since a check before the rollout sees the old version, and how to tell the service is healthy. Check first that the service is healthy since the deploy, then that the change works the way its users use it. Once the check passes, set the issue Done. Report as `.agents/handoff.md` says.
