# Events

`Event` declares an event type and where it is read from; each surface serves it, and a caller watches its occurrences as they happen. build-events serves `build.finished`, read from its store, over MCP, HTTP and RPC, and its CLI watches it.

## Sub-features

- `events-watch` streams an occurrence to a watcher as the action that causes it runs.
- `events-cli` gives a command per action and a `watch` command per event type.

## How to get to it (user POV)

A member runs `node --import tsx examples/build-events/src/cli.ts watch build.finished`, with `BUILDS_URL` naming the server and `BUILDS_TOKEN` their token, and each occurrence prints as a line of JSON.

## Driving it with the example's CLI

Preconditions: `PORT=3419 WEBHOOKS_DIR="$run/webhooks" node --import tsx examples/build-events/src/server.ts >"$run/events-server.log" 2>&1 &`, its PID recorded, and the log prints `Listening`; `export BUILDS_URL=http://127.0.0.1:3419 BUILDS_TOKEN=grace`.

- **Watch.** `node --import tsx examples/build-events/src/cli.ts watch build.finished >"$run/events-watch.txt" 2>&1 &`, its PID recorded, then wait until it is connected (a few seconds).
- **Cause one.** `… cli.ts finish-build --pipeline web --status passed` prints `{"id":"build-1","pipeline":"web","status":"passed"}`.
- **Proof.** Within seconds `$run/events-watch.txt` holds one line: an `Occurrence` named `build.finished` whose `data` is that build, with a `cursor`. Stop the watch by its PID.

## Gotchas

- Start the watch before the build: the proof is an occurrence reaching a watcher that was already connected.
- Members see only the pipelines they may; `grace` may see `web`.
- Without `WEBHOOKS_DIR` the server keeps subscriptions in `.build-events/webhooks` in the repository.
