# ActionMcp

MCP tools from implementations, on Effect's native `McpServer`: one tool per served action, named after it. `layerHttp` mounts a Streamable HTTP endpoint, for clients that connect to a URL; `runStdio` is the whole program of a subprocess a local agent starts. For a model your own code calls in process, use [ActionToolkit.md](ActionToolkit.md).

Failures: [ActionMcp-failures.md](ActionMcp-failures.md).

## Serve tools over HTTP

Merge `layerHttp` into the routes, beside any other surface, and serve them with `HttpRouter.serve`:

```ts example=quickstart/src/routes.ts
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import { Layer } from "effect";

import { Http } from "./Api.js";
import { greeting } from "./greeting/handlers.js";

export const routes = Layer.mergeAll(
  ActionHttp.layer(Http, greeting),
  ActionMcp.layerHttp(greeting, { name: "greetings", version: "1.0.0" })
);
```

[quickstart/src/server.ts](node_modules/@gjermundgaraba/effect-actions/examples/quickstart/src/server.ts) serves them. Surfaces in one set of routes share each builder, as `Action.implement` says: [notes-service/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/routes.ts).

- Claude Code 2.1 and Codex CLI 0.162 connect: `claude mcp add --transport http <name> <url>/mcp --header "Authorization: Bearer <token>"`, `codex mcp add <name> --url <url>/mcp --bearer-token-env-var <VAR>`; [mcp-tools](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/README.md#connect-a-client) has stdio and Claude Desktop.
- Where an endpoint without `authentication` listens, and its body limit: [mcp-tools/src/server.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/server.ts).
- **On a serverless host**, such as Cloudflare Workers, pass `requestScoped: true`: [notes-service/src/worker.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/worker.ts).
- `McpServer.middleware` and `McpServer.visibility` provided around the endpoint run for its tools and its native features alike. A limit that must hold on every surface goes in the handlers: [kitchen-sink/src/issues/write-limit.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/issues/write-limit.ts).

## Serve tools over stdio

Provide `Stdio` and the startup services, then run it:

```ts example=notes-service/src/stdio.ts
import { NodeRuntime, NodeStdio } from "@effect/platform-node";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionCli from "@gjermundgaraba/effect-actions/ActionCli";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import { Effect } from "effect";

import { identity } from "./identity/handlers.js";
import { CurrentUser } from "./identity/Identity.js";
import { demoUsers } from "./identity/users.js";
import { notes } from "./notes/handlers.js";
import { NoteStore } from "./notes/store.js";
import { status } from "./status/handlers.js";

ActionMcp.runStdio([status, notes, identity], {
  name: "notes-service",
  version: "1.0.0",
}).pipe(
  Effect.provideService(CurrentUser, demoUsers.ada),
  Effect.provide([
    NodeStdio.layer,
    NoteStore.layerMemory,
    Action.layerIdempotency,
  ]),
  ActionCli.logToStderr,
  NodeRuntime.runMain()
);
```

[mcp-tools/src/stdio.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/stdio.ts) serves public tools. What `ActionCli.logToStderr` moves, and what it cannot, is on `ActionCli.logToStderr`. Test the tools without a process: [Testing.md](Testing.md#test-mcp-tools).

To try a server by hand, send one request as `ActionMcp.request` builds it, its 2026-07-28 metadata in `_meta`: [mcp-tools](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/README.md#connect-a-client) has the `curl`, with HTTP's five headers, and [notes-service](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/README.md#run-it) the stdio command.

## Decode a tool result from another client

Use `ActionMcp.client` to make and decode a call over HTTP. If another MCP client already called [listNotes](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/notes/Notes.ts), pass its tool result to `yield* ActionMcp.decodeResult(ListNotes, result)` instead. Pass the whole result, including content blocks and metadata, not the surrounding JSON-RPC reply or just `structuredContent`.

## Describe tools to a model

A tool is its contract ([Action.md](Action.md#define-a-contract)): a model knows only the action's name, its `description`, and its input schema with each field's `description`; how the tool presents itself is `Action.Options`'s `mcp`. The server's `instructions` say what the tools are for together. See [mcp-tools/src/printers/Printers.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/printers/Printers.ts) and [mcp-tools/src/instructions.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/instructions.ts).

- Constrain in the schema what a model may send: `PrinterId` in [mcp-tools/src/printers/Printers.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/printers/Printers.ts). Which checks reach the listed schema is on `Action.Options.input`.
- A model acts on a declared error's `message`, so write it for the model: [mcp-tools/src/platform/print-farm.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/platform/print-farm.ts).
- A model reads a success whose schema is a string as it is, and an object or a `NullOr` of a string as escaped JSON, so return text it reads or copies, such as a file's lines or a command's output, as a string success: `greet` in [quickstart/src/greeting/Greeting.ts](node_modules/@gjermundgaraba/effect-actions/examples/quickstart/src/greeting/Greeting.ts). What each shape sends is on `layerHttp`.
- `ActionMcp.Options`'s `contracts` lists the tools, and only listed actions must suit MCP: [kitchen-sink/src/Actions.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/Actions.ts). Leave out an action a model should not call, or one that takes a secret ([Action.md](Action.md#define-a-contract)).

## Return images and other media

Give the success an `Action.Image` field and return its bytes and MIME type from the handler: `get_camera_snapshot` in [mcp-tools/src/printers/Printers.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/printers/Printers.ts); `ActionMcp.client` decodes it back. A tool that answers text or an image, such as one reading a file that may be a picture, takes `Schema.Union([Schema.String, Action.Image])` as its success and returns either. Where `ActionMcp` refuses one is on `Action.Image`: [kitchen-sink/src/Actions.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/Actions.ts).

## Protect tools

Name the protected actions' authentication descriptor as `authentication` and provide its provider to the routes: [notes-service/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/routes.ts). Write the [descriptor](Authentication.md#declare-how-callers-sign-in) and its [provider](Authentication.md#verify-credentials) once for every surface, and [publish discovery](Authentication.md#publish-oauth-discovery) so an MCP client finds where to sign in. What a signed-in caller may do is each implementation's [`authorize`](Action.md#authorize-calls), which runs on every call of a protected tool.

- **One endpoint or two.** What a mixed endpoint, serving public and protected tools, shows and runs signed out, and how to hide its protected tools then, is on `ActionMcp.LayerHttpOptions`'s `authentication`.
- Test as a signed-in caller ([Testing.md](Testing.md#test-as-a-signed-in-caller)): [notes-service/test/routes.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/test/routes.test.ts).

## Serve events

List [event implementations](Event.md) beside the actions, and their event types in `contracts` where it is given: `layerHttp` and `runStdio` serve them as MCP events, SEP-3415's `events/list`, `events/poll` and `events/stream`, to 2026-07-28 clients. Experimental, as [events](Event.md) are.

```ts example=build-events/src/routes.ts
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";
import * as Webhook from "@gjermundgaraba/effect-actions/Webhook";
import { Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { Http } from "./Api.js";
import { buildEvents } from "./builds/events.js";
import { builds } from "./builds/handlers.js";
import { logs } from "./builds/log.js";
import { statusEvents } from "./builds/status.js";
import { deployEvents } from "./deploys/events.js";
import { deploys } from "./deploys/handlers.js";
import { Login } from "./identity/Identity.js";
import { authenticate } from "./identity/verifier.js";
import { Rpc } from "./Rpc.js";

const implementations = [
  builds,
  logs,
  buildEvents,
  statusEvents,
  deploys,
  deployEvents,
];

const mcp = ActionMcp.layerHttp(
  [builds, buildEvents, statusEvents, deploys, deployEvents],
  {
    name: "build-events",
    version: "1.0.0",
    authentication: Login,
  }
);

const api = ActionHttp.layer(Http, implementations);

const rpc = ActionRpc.layer(Rpc, implementations).pipe(
  Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const routes = Layer.mergeAll(mcp, api, rpc).pipe(
  Layer.provide(authenticate),
  Layer.provide(Webhook.layer({ persist: true }))
);
```

[build-events/test/routes.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/test/routes.test.ts) streams `build.finished` and polls `deploy.requested` with `client`. What each method answers, and when the endpoint refuses to start, is on `layerHttp`; what a watch fails with is on `client`.

Webhook delivery, `events/subscribe` and `events/unsubscribe`, is `Webhook.layer`'s ([Webhook.md](Webhook.md)), provided to the endpoint.

- **Which deployment.** Push needs a server that outlives a request, so a `requestScoped` endpoint serves events by poll, and by webhook where `Webhook.layer` is provided or the event is a protected one `ActionEntity.reaching` serves ([ActionEntity.md](ActionEntity.md#deliver-its-events-by-webhook)). Sources, logs, `subscription` hooks' leases and webhook subscriptions are built once with the endpoint, either way. On a host with no lasting process, such as a serverless platform, serve check sources alone, without a `subscription` hook or `Webhook.layer`: nothing refuses the others, and under `Event.layerMemory` each instance keeps its own log of a log source, whose cursors another reads as a gap, and its own leases and webhook subscriptions, lost as it ends.

## Allow browser clients

A browser MCP client sends its page's `Origin`. List the origins it may come from as `allowedOrigins`, and add CORS where one is configured, allowing `ActionMcp.allowedHeaders` and exposing `ActionMcp.exposedHeaders`: [mcp-tools/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/routes.ts), and [kitchen-sink/src/cors.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/cors.ts) with authentication.

- Authentication runs before the Origin check, so a request from an unlisted origin that must authenticate, or sends a token, gets 401 without a valid one, not 403.
- `allowedOrigins` checks no `Host`, and a request sending no `Origin` passes. A `Host` check, or an Origin check that must run first, is a request policy: [ActionHttp.md](ActionHttp.md#check-host-and-origin).

## Add native prompts and resources

Merge Effect's own `McpServer.resource`, `McpServer.prompt` and `McpServer.toolkit` layers into one and pass it as `features`: [kitchen-sink/src/issues/guide.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/issues/guide.ts), given in [kitchen-sink/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/routes.ts) and [kitchen-sink/src/stdio.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/stdio.ts). Where their services come from is on `ActionMcp.Options`'s `features`, and when they need a credential on `ActionMcp.LayerHttpOptions`'s `authentication`.

## Send notifications from a handler

A handler yields `McpServer.McpServer` and sends through it: `server.notifications["notifications/progress"]({ progressToken, progress })`. `McpSchema.McpRequestContext` holds what the client sent: its `clientInfo`, and the request's `_meta` as `requestMetadata`. The endpoint and `runStdio` provide both; an implementation also served on another surface reads them with `Effect.serviceOption`.

- On 2026-07-28, a progress notification is sent only with the token its request carried, `requestMetadata?.progressToken`. With another, or when the client sent none, it is dropped silently.
