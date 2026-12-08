---
name: verify-effect-actions
description: "Check a change to the effect-actions library by hand, end to end: run its example applications and drive each surface they serve (HTTP, MCP, the CLI, Effect RPC, events and the AI Toolkit) the way a consumer's caller does. Use before pushing a change to src/, examples/ or docs, and whenever a test passing isn't proof that a caller sees the change."
---

# Verify effect-actions

effect-actions is a library, so what a user touches is an application built on it. The examples under `examples/` are those applications: each imports the package by its name, and inside this repository that name resolves to `src/` (`package.json`'s `exports`), so an example started from the repository root runs the change you made, with no build. Drive the example whose surface the change touches, as its callers do, with `curl`, the example's own CLI and its own clients.

The feature map, one file per surface, is in [features/README.md](features/README.md).

## What this doesn't reproduce

- A consumer installs the packed `dist/` from npm, not `src/`. `vp run test:package` packs every workspace package, installs them together in a fresh consumer at each peer range's lowest version, type-checks their entry points, runs the quickstart and imports every entry point from the packed packages: run it when a change touches the build, `exports`, declarations, peers or what ships in `docs/` and `examples/`.
- The examples' identities are demos: a token is a user's name, and no authorization server stands behind notes-service's OAuth discovery. A real verifier and OAuth server are the application's.
- The serverless entrypoints (`worker.ts`) and Cloudflare's entity runtime are not run here; `vp test` runs the worker's fetch handler in memory.
- The assistant's model is scripted (`examples/assistant/src/agent.ts`); no provider is called.

## Launch

From the repository root, after `vp install`. Pick a free port per server, so two runs never drive one instance, and keep each run's files in its own evidence directory:

```sh
run=.verify/$(date +%Y%m%d-%H%M%S) && mkdir -p "$run"
PORT=3417 node --import tsx examples/notes-service/src/server.ts >"$run/notes-server.log" 2>&1 &
echo $! >"$run/notes-server.pid"
```

It is ready when the log prints `Listening on http://127.0.0.1:3417` and `curl -fsS http://127.0.0.1:3417/healthz` prints `ok`. live-rpc and build-events start the same way, with the commands in their feature files. Stores are in memory, so each start is empty, except build-events' webhook subscriptions, kept in `WEBHOOKS_DIR`: point it into `$run`.

The examples run the source as it was when the process started. Restart a server after every edit to `src/` or `examples/`.

## Doctor

Before driving, and whenever a result looks wrong:

```sh
curl -fsS http://127.0.0.1:3417/healthz
ps -o pid,lstart,args -p "$(cat "$run/notes-server.pid")"
```

`/healthz` prints `ok`, and `ps` shows the process you started, started after your last edit. If `/healthz` answers but the PID isn't ours, another run owns the port: pick another port rather than drive it.

## Drive

Each feature file gives the exact commands and the answer that proves the feature works. Drive every surface the change touches, and each entry point the map lists for it, not only the most convenient one. A refusal is a journey too: a change to authorization, errors or input decoding is proved by the refused call's status and body as much as by the accepted one.

## Evidence

Write every command's output into `$run`, as `<feature>-<step>.txt` (`curl -s -w ' %{http_code}\n' … | tee "$run/http-create.txt"`), and the servers' logs beside them. `.verify/` is in `.gitignore`. A proof shows the call and the answer, and the state after it read back through another call or surface, such as a note created over HTTP and listed through MCP or the CLI. Exercise the public surface only, never a handler or a store called directly.

## Cleanup

Stop the servers you started, by the PIDs you recorded, never by name:

```sh
for f in "$run"/*.pid; do kill "$(cat "$f")" 2>/dev/null; rm "$f"; done
```

Remove scratch state you put outside `$run`, such as a CLI's output file. Keep `$run`: it holds the evidence.
