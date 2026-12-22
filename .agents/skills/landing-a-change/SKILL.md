---
name: landing-a-change
description: "Use when asked to ship, open or update a PR, address PR comments, or merge. Covers branch review, evidence, checks and merge readiness."
---

# Landing a change

Follow [AGENTS.md](../../../AGENTS.md#working-safely-and-validating) for the scope of the request. Load `review-findings` when feedback arrives.

## Opening or updating a PR

1. For code changes, commit the scoped work and run `no-comments` on the branch. This pass pre-approves the cheapest in-scope type, runtime check or lint rule that enforces a constraint comment. Skip the pass for prose alone.
2. Run the checks for this kind of change in AGENTS.md. Use `verify-effect-actions` for affected library surfaces. Record the results and any checks you couldn't run.
3. Commit the remaining changes in scope and push the branch.
4. Start a review subagent with `deslop` and `architecture`. Ask it to check correctness and find worthwhile simplifications against the requested outcome. Unless the change is small as defined in `ticket-spec`, also start a reviewer with `long-term-review` and `architecture` to assess the approach. Follow [Independent reviews](../../handoff.md#independent-reviews). Give each reviewer the repository, branch, base, requester's words, any spec link and the issue's “Done when” or requested outcome. Both reviews are read-only.
5. Evaluate findings with `review-findings`. Recheck and push any fixes.
6. Open or update the PR as described below. For a tracked ticket, follow `issue-tracking`. If the request ends at the PR, report its link and any outstanding checks or reviews and leave it open.

When asked to prepare an existing PR for merge, complete any missing checks. New comments alone don't restart the whole process. Address them under “Ready to merge” within the scope of the request.

## The pull request

The title says in plain words what changes for the people who use the project. The description is for a reviewer who hasn't seen the ticket, in this order:

- **Why:** the problem or request the change answers, with a link to the issue or spec when available.
- **How:** the approach in a few lines, in the design's own terms, not a list of files.
- **Database:** each change to a database's schema or stored data, with the reason for it. Leave it out when no database changes.
- **Watch for:** each thing a reviewer must know before merging, such as a breaking change, a behaviour that changes, a migration, a choice you made by yourself, or a check you could not run. Leave it out when there is none.
- **Proof:** each check from step 2 with the result that settles it, such as the command and its decisive output, or what the end-to-end run did and showed. For a visual change, show each state it changes as one row of a table with the columns State, Before and After, so the two screenshots sit side by side, and a recording from the run in step 2 of each interaction it changes, such as a dialog opening, a form refusing input or a page scrolling.
- **Tests added:** for each new test, which later change would break it and what that would cost. Leave it out when there are none.

The before screenshots are the ones `ticket-spec` has you take before your first edit. If you have none, run the base commit in a git worktree beside your branch and take them there. Leave a before out only for a state that is new, or when the base won't run, and say why in its Before cell.

Stop each recording before the browser or app closes, or the file can be empty, and convert it to an H.264 MP4 with ffmpeg. Look at every file before it leaves your machine, each recording as ffmpeg frame strips that cover all of it, since an image viewer shows only a video's first frame. No key, token, cookie, connection string or personal data may show in it, nor in the text: crop it, re-record it, or leave it out and say why.

Upload the files with `--attach` on `gh pr create` or `gh pr edit`, run with the classic `repo`-scope token AGENTS.md names, so GitHub shows images inline and plays video. Write each file in the description as `![<state>](./<file>)`, a recording alone in its paragraph: `gh` replaces only those, so check with `gh pr view --json body` that no local path is left.

Without such a token, push the files in a commit no branch holds to `refs/evidence/<branch>`, on top of it when it exists, embed images by their `blob/<commit>/<file>?raw=true` URL, and for a recording embed a GIF of it and link the MP4.

When a later push changes what the description says, update it.

## Ready to merge

Handle comments within the requested scope. Answer each human and bot comment with a fix or a reason. Group fixes into one push where possible. Recheck later findings on their merits. Merge or rebase the target branch into the PR only to resolve conflicts.

Merge only when authorized under AGENTS.md. Get human review as `asking-the-owner` describes. A PR approval counts as that person's yes. Wait for the required reviews and checks. Before merging, verify that all checks on the current head are green or skipped, every comment is fixed or answered, the required reviews are complete and the PR merges cleanly with its target.

Once authorized and ready, merge the PR. A queue entry is still pending. If the queue drops the PR, fix the cause and requeue. Confirm the merge on the target branch, then follow `issue-tracking` for any ticket and report as [handoff.md](../../handoff.md) describes.
