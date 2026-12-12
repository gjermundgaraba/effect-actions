# AI Toolkit

`ActionToolkit` gives a model actions as a native Effect AI `Toolkit`, each call made as the caller it names, and asks for approval where a tool needs it. The assistant example drives it with a scripted model, so no provider is called.

## Sub-features

- `toolkit-call` runs a tool the model calls, as the signed-in user.
- `toolkit-approval` holds a call for approval before it runs.
- `toolkit-refuse` answers a declared error to a caller without the scope.

## How to get to it (user POV)

An application hands the toolkit to its model. `src/agent.ts` runs a scripted conversation; `src/cli.ts` reads and changes the same tasks from a terminal.

## Driving it with the example's agent and CLI

Preconditions: `export ASSISTANT_TASKS="$run/tasks"`, a directory that doesn't exist yet.

- **Run the agent.** `node --import tsx examples/assistant/src/agent.ts | tee "$run/toolkit-agent.txt"` exits 0.
- **Proof.** As `ada`, `addTask` adds `Book the venue`; `Add a task {"title":"Send invitations","assignee":"grace"} waits for approval`, then adds it; the model answers `"Both tasks are on the list."`. As `guest`, `addTask` answers `{"_tag":"Forbidden","message":"Requires tasks:write."}` and `listTasks` lists both tasks.
- **Read back.** `node --import tsx examples/assistant/src/cli.ts list-tasks` prints `[ ] 1 Book the venue (ada)` and `[ ] 2 Send invitations (grace)`.

## Gotchas

- Running the agent again adds the same tasks again: start from a fresh `ASSISTANT_TASKS` directory.
- Without `ASSISTANT_TASKS` the directory is in the system's temporary directory and outlives the run.
