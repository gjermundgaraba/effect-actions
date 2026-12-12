# build-events

A CI service with three event sources. Members watch the pipelines they have access to over HTTP, MCP, Effect RPC or the CLI. The server also delivers events by webhook. A second service, the notifier, watches failed builds that way.

- `build.finished` reads finished builds from the store after a cursor.
- `pipeline.status` sends a pipeline's latest status, then updates only when that status changes.
- `deploy.requested` reads a log of occurrences published by the deploy action.

`startBuild` reports progress while it runs. `tailLog` streams log lines over HTTP and RPC and through the remote CLI. The MCP endpoint leaves out this streaming action.

## Run it

After `vp install`, run the server and the watch in separate terminals from the repository root. Once the watch connects, finish a build in a third terminal. For the optional notifier, set `TUNNEL_URL` to a public HTTPS URL forwarding to port 3001.

```sh
node --import tsx examples/build-events/src/server.ts
BUILDS_TOKEN=grace node --import tsx examples/build-events/src/cli.ts watch build.finished
BUILDS_TOKEN=grace node --import tsx examples/build-events/src/cli.ts finish-build --pipeline web --status passed
BUILDS_TOKEN=grace PUBLIC_URL="$TUNNEL_URL" node --import tsx examples/build-events/src/notifier.ts
vp test examples/build-events
```

`WEBHOOKS_DIR` (default `.build-events/webhooks`) is where the server keeps webhook subscriptions, so it can restore them on restart. The build store and event log are in memory, so subscribers can receive a gap after a restart. Its files hold each subscriber's secret: give the directory to that server alone, one directory per server process, since the server is the store's only writer.

## Layout

```text
src/
├── identity/
│   ├── Identity.ts    contract: CurrentMember and the Login descriptor, with its principal and schema
│   ├── members.ts     the demo members
│   └── verifier.ts    Login's verifier: a token is a member's name
├── builds/
│   ├── Builds.ts      contract: the build schema, finishBuild, startBuild, tailLog, build.finished and pipeline.status
│   ├── store.ts       BuildStore: finished builds read by cursor, its epoch, and its Layer
│   ├── handlers.ts    Action.implement: finishBuild, and startBuild reporting progress, each notifying both build sources
│   ├── log.ts         Action.implement: tailLog, answering a stream of log lines
│   ├── events.ts      Event.implement: build.finished, a check source
│   └── status.ts      Event.implement: pipeline.status, a current source keyed by pipeline
├── deploys/
│   ├── Deploys.ts     contract: the deploy schema, requestDeploy and deploy.requested
│   ├── approvers.ts   Approvers: who stands by to approve deploys, and its Layer
│   ├── handlers.ts    Action.implement: requestDeploy, publishing deploy.requested
│   └── events.ts      Event.implement: deploy.requested, a log source with a subscription hook
├── Api.ts             the HTTP binding: the actions' routes and the events' routes
├── Rpc.ts             the RPC binding: the actions' rpcs and the events' stream rpcs
├── routes.ts          the MCP endpoint, the HTTP routes and the rpcs, from one list of implementations, and webhook delivery
├── server.ts          entrypoint: the stores, the events announced, a body limit, webhook delivery's client, resolver and store, and Node's HTTP server
├── commands.ts        ActionCli.remote: a command per action, and `watch` per event type
├── cli.ts             entrypoint: the commands, calling the server over HTTP
├── notifier/
│   ├── Notices.ts     the failed builds the notifier was told of, and its Layer
│   └── routes.ts      the notifier: its receiver, and its watch by webhook reading from it
└── notifier.ts        entrypoint of the notifier, a second service
test/
├── support/           as: the caller of a call or subscription; inMemory: what the routes need, in memory
├── builds/            watching build.finished in process, a progress report and a log's stream
├── deploys/           watching deploy.requested in process
├── routes.test.ts     streaming build.finished and polling deploy.requested over MCP
├── http.test.ts       watching builds over HTTP as SSE, in memory
├── rpc.test.ts        watching over Effect RPC, in memory
├── webhooks.test.ts   subscribing a callback, and the signed POSTs it receives, in memory
├── notifier.test.ts   the notifier told of failed builds by webhook, both services in memory
└── commands.test.ts   `watch build.finished` printing lines of JSON, in memory
```

## Where to look

| To see | Read |
| --- | --- |
| An event type beside the actions of its domain | `src/builds/Builds.ts` |
| A check source, its cursor the store's own | `src/builds/events.ts` |
| The latest status and changes for one pipeline | `src/builds/status.ts`, `test/builds/status.test.ts` |
| A cursor that tells a restart apart, as `truncated` | `src/builds/store.ts` |
| An action reporting progress as it runs | `src/builds/handlers.ts` |
| An action answering a stream | `src/builds/log.ts` |
| What a member may see, checked in the data access | `src/builds/store.ts` |
| A log source, and each subscriber's `match` | `src/deploys/events.ts` |
| Publishing to a log source from an action | `src/deploys/handlers.ts` |
| Waking a check source's subscribers after a write | `src/builds/handlers.ts` |
| Something set up upstream while a subscription lasts | `src/deploys/events.ts` |
| Watching events in process, with an action causing them | `test/builds/events.test.ts` |
| Serving events over MCP, and what it needs of `Login` | `src/routes.ts` |
| Watching over MCP, by stream and by poll | `test/routes.test.ts` |
| Binding events to HTTP routes beside the actions | `src/Api.ts` |
| Watching builds over HTTP with SSE | `test/http.test.ts` |
| Serving events as stream rpcs, and their serialization | `src/routes.ts` |
| Watching over RPC | `test/rpc.test.ts` |
| Watching from a command line, as lines of JSON | `src/commands.ts` |
| Delivering events by webhook, and what it needs | `src/routes.ts`, `src/server.ts` |
| Keeping webhook subscriptions past a restart | `src/server.ts`, `src/identity/Identity.ts` |
| Subscribing a callback, and checking each signature | `test/webhooks.test.ts` |
| Watching by webhook from a second service | `src/notifier/routes.ts` |
| Two services in memory, each calling the other | `test/notifier.test.ts` |
