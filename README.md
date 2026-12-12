# effect-actions

Define an Effect action once. Serve it over HTTP, MCP and Effect RPC, hand it to a model as a native Toolkit, and run it from a CLI. Same schemas, same handler, Effect's own servers and clients underneath. Events go the same way: watched over HTTP, MCP, Effect RPC and the CLI, or delivered by webhook.

**If you are a coding agent**, start at [docs/README.md](docs/README.md), not here. It routes every task, protecting an action and limiting request bodies included, to its page and its example.

## Looks like this

A contract says what an action takes and answers, and who may call it:

```ts
const Greet = Action.make("greet", {
  description: "Greet someone by name.",
  input: { name: Schema.String },
  success: Schema.String,
  readOnly: true,
  caller: Action.Anyone,
});
```

An implementation binds it to its handler:

```ts
const greeting = Action.implement(Greet, ({ name }) =>
  Effect.succeed(`Hello, ${name}!`)
);
```

A binding gives it a route, for the server to serve and a client to call:

```ts
const Http = ActionHttp.make([Greet]);
```

And the same implementation is served on every surface the host wants:

```ts
const routes = Layer.mergeAll(
  ActionHttp.layer(Http, greeting),
  ActionMcp.layerHttp(greeting, { name: "greetings", version: "1.0.0" })
);
```

Serve `routes` with Effect's `HttpRouter.serve` and a platform server, as [examples/quickstart](examples/quickstart) does, file by file, and you have `POST /api/greet` and an MCP tool named `greet` at `/mcp`. Here are other ways to use the same contract and implementation. The remote CLI command calls the HTTP server at `baseUrl`.

```ts
const { toolkit, layer } = ActionToolkit.make(greeting);
const cli = ActionCli.make(greeting, { name: "greetings" });
const remote = ActionCli.remoteCommand(Http, Greet, {
  connection: { baseUrl },
});
const local = Action.client(greeting);
const rpc = ActionRpc.layer(ActionRpc.make([Greet]), greeting);
```

Build the typed HTTP client with a base URL and provide an Effect `HttpClient`, as in [quickstart/src/client.ts](examples/quickstart/src/client.ts). Each action becomes a method.

```ts
Effect.gen(function* () {
  const client = yield* ActionHttp.client(Http, { baseUrl });

  return yield* client.greet({ name: "Ada" });
});
```

## Why

- Input, success and errors are declared once. Routes, tools, CLI flags, clients and the OpenAPI document are derived from that declaration, so they cannot disagree.
- A handler can fail only with the errors its action declares and four built-in ones (400, 401, 403, 503), and every client decodes them as typed values.
- Every contract states who may call it: `caller: Action.Anyone`, or the identity service a caller must have. Remote surfaces authenticate protected calls with the application's provider. For local commands, MCP over stdio and the Toolkit, the host supplies the caller.
- Authorization is written once, on the implementation: `Action.implement(actions, handlers, { authorize })`, required for protected actions. Every surface runs it before a protected handler. A rule can use the contract's `readOnly` flag to distinguish reads from writes.
- Public and protected routes share one binding, one OpenAPI document and one client, and a handler's startup services are built once per [layer graph](docs/Action.md#share-one-build-across-servers), however many surfaces serve it.
- The pieces are Effect's own: a native `HttpApi`, `McpServer`, `RpcServer` and `RpcClient`, with no SDK runtime dependency, so OpenAPI, Swagger, Scalar and `HttpApiClient` work unchanged.
- Tests run in memory: `Action.client` calls an implementation in process, and `Testing.layer(routes)` serves the routes and tools to typed clients without opening a port.

## Install

```sh
pnpm add @gjermundgaraba/effect-actions effect@~4.2.0
```

It needs Node.js 26.13.1 or newer and TypeScript 7 or newer. It is ESM only ([docs/setup.md](docs/setup.md#install)). Add `@effect/platform-node@~4.2.0` to serve or run a CLI from Node, and `@types/node` for its `node:` imports. Every module is a subpath import (`.../Action`, `.../ActionHttp`, ...); there is no package root, so a contracts-only bundle never loads a server.

If you use Better Auth, the [companion package](https://github.com/gjermundgaraba/effect-actions/tree/main/packages/better-auth) connects your instance to protected actions. Its [notes example](https://github.com/gjermundgaraba/effect-actions/tree/main/packages/better-auth/examples/better-auth-notes) accepts session cookies, API keys and OAuth access tokens.

## Examples

[examples/](examples/README.md) holds complete applications, each a directory you can run, with its own tests, laid out the way we recommend for an application: a folder per domain, the contract in one file a browser can import, one entrypoint per way of running it. They are type-checked and tested with the library and ship in the package.

- [quickstart](examples/quickstart/): the program above.
- [notes-service](examples/notes-service/): a service with bearer authentication, a JSON API and MCP tools from one implementation, a CLI and a browser client. Most applications are this.
- [mcp-tools](examples/mcp-tools/): an MCP server whose tools wrap an upstream HTTP API.
- [assistant](examples/assistant/): no server, the same implementations as a model's tools and as local commands.
- [live-rpc](examples/live-rpc/): Effect RPC over a WebSocket.
- [shopping-carts](examples/shopping-carts/): carts as Effect Cluster entities, reached from JSON routes.
- [build-events](examples/build-events/): events watched over MCP, HTTP, RPC, a command line and webhooks, and actions reporting progress and answering a stream.
- [kitchen-sink](examples/kitchen-sink/) combines HTTP, MCP, RPC, CLI and Toolkit in a multi-tenant issue tracker. Its [index](examples/kitchen-sink/README.md#index) maps features to files.

## Docs

[docs/](docs/README.md) is written for coding agents: one short page per module, organized by task, each linking to the example files that show the task working. Start at [docs/README.md](docs/README.md).

## For agents

The `effect-actions` skill puts the docs in front of a coding agent. With the [skills CLI](https://github.com/vercel-labs/skills), for any agent it supports:

```sh
npx skills add gjermundgaraba/effect-actions --skill effect-actions
```

As a Claude Code plugin:

```text
/plugin marketplace add gjermundgaraba/effect-actions
/plugin install effect-actions@effect-actions-marketplace
```

As a Codex plugin:

```sh
codex plugin marketplace add gjermundgaraba/effect-actions
codex plugin add effect-actions@effect-actions-marketplace
```

The skill is generated from `docs/` on the main branch, which can be ahead of the latest release. Its links to the examples are paths into the installed package, `node_modules/@gjermundgaraba/effect-actions/examples`, which an agent reads without a network; the pages of the installed version are beside them, in `node_modules/@gjermundgaraba/effect-actions/docs`.

## Status

The `effect` peer range is in [docs/setup.md](docs/setup.md#install). Actions use JSON codecs and take no file uploads. HTTP and Effect RPC support [streaming results](docs/Action-streams.md). MCP and Toolkit tools collect a stream into one array. [Events](docs/Event.md) are experimental. Token verification and the authorization rule belong to the application; the library supplies the authentication descriptor and provider, runs the rule, and answers the refusals. See [what the library leaves to you](docs/README.md#what-the-library-leaves-to-you).

## Acknowledgements

A few ideas (like the native Toolkit and CLI projections) are inspired by the excellent [rat-stack](https://github.com/joelhooks/rat-stack) by Joel Hooks.

## Contributing

Set up with [Vite+](https://viteplus.dev/guide/): `vp install`, then `vp run ready` runs every check. The rules for changing the library are in [AGENTS.md](https://github.com/gjermundgaraba/effect-actions/blob/main/AGENTS.md). MIT licensed.

## Releasing

The release steps are in [AGENTS.md](https://github.com/gjermundgaraba/effect-actions/blob/main/AGENTS.md#release).

`.github/workflows/effect-latest.yml` runs the full check weekly against the newest Effect 4.x, so a minor release that passes can be admitted to the `effect` peer range.
