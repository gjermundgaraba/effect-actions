# kitchen-sink

A multi-tenant issue tracker. Members file, discuss and close issues and attach screenshots over HTTP, Effect RPC or the CLI. MCP tools can retrieve attachments. The assistant can list and read issues and, with approval, comment on them or close them. Operators suspend workspaces on a second port, or from a console on the host.

The [index](#index) maps each export and option to the file that shows it.

## Run it

From the repository root, after `vp install` (from an installed package, see [Run one](../README.md#run-one)):

```sh
node --import tsx examples/kitchen-sink/src/server.ts    # members on 127.0.0.1:3000, operators on :3001
node --import tsx examples/kitchen-sink/src/seed.ts      # files ACME-1 with a screenshot and a comment

export TRACKER_TOKEN=ada TRACKER_WORKSPACE=acme          # a demo member, see below
node --import tsx examples/kitchen-sink/src/cli.ts --help
node --import tsx examples/kitchen-sink/src/cli.ts list-issues -n 5
node --import tsx examples/kitchen-sink/src/cli.ts get-issue ACME-1
echo "It crashes on an empty draft" | node --import tsx examples/kitchen-sink/src/cli.ts create-issue --title Crash
node --import tsx examples/kitchen-sink/src/cli.ts ask-assistant --prompt "Close what is done."   # answers with a call to approve
node --import tsx examples/kitchen-sink/src/cli.ts export-issues      # each issue as it arrives, with progress on stderr
node --import tsx examples/kitchen-sink/src/cli.ts watch issue.changed   # each change, until stopped

# The admin port takes an operator key, not a member's token.
curl -s 127.0.0.1:3001/admin/suspendWorkspace -H 'Content-Type: application/json' \
  -H 'X-Operator-Key: ops-key' -d '{"workspace":"acme"}'

node --import tsx examples/kitchen-sink/src/ops.ts list-workspaces   # the operators' console, no server
node --import tsx examples/kitchen-sink/src/agent.ts                 # the assistant, with a scripted model

vp test examples/kitchen-sink
```

`HOST`, `PORT`, `ADMIN_PORT`, `PUBLIC_URL`, `ADMIN_URL` and `MCP_ORIGIN` configure the server; `TRACKER_URL` points the CLI and the seed at it. `stdio.ts` is an MCP server for a local agent to start as a subprocess: from the repository root, register it with `claude mcp add tracker -- "$PWD/node_modules/.bin/tsx" "$PWD/examples/kitchen-sink/src/stdio.ts"`, full paths since the host starts it in a directory of its choosing. `sdk.ts` and `browser.ts` are imported by client code, not run. The OpenAPI document is at `/api/v1/openapi.json`, Swagger UI at `/docs`, the MCP endpoint at `/mcp`, the socket at `/rpc`.

| Credential | Who | May |
| --- | --- | --- |
| `Authorization: Bearer ada` | ada, in acme or globex | read and write in acme, read in globex |
| `Authorization: Bearer linus` | linus, in acme | read |
| `Authorization: Bearer grace` | grace, in globex | read and write |
| `Cookie: tracker_session=ada-at-acme` | ada in acme | read and write |
| `Cookie: tracker_session=grace-at-globex` | grace in globex | read and write |
| `X-Operator-Key: ops-key` | operator `ops` | list, suspend and resume workspaces |
| `X-Operator-Key: support-key` | operator `support` | list workspaces |

The members' HTTP routes, MCP endpoint and RPC methods accept either a bearer token or a session cookie. The token takes precedence when a request sends both. A bearer request names its workspace in `X-Workspace: acme`; a session names its own. `kay` (token `kay`, session `kay-at-acme`) is a member of acme granted no scope yet. Members with `issues:read` can use either credential to download an image at `GET /attachments/<id>`.

## Layout

```text
src/
├── identity/              who is calling
│   ├── Identity.ts        contract: CurrentMember, scopes, the Login descriptor of a token or a session, whoAmI
│   ├── members.ts         DEMO ONLY: the people of the demo
│   ├── directory.ts       Directory: who a token or a session names
│   ├── authenticate.ts    Authentication.layer for Login's token and session, OAuth discovery
│   ├── authorize.ts       the members' rule: readOnly to a scope
│   ├── quota.ts           the request quota, as HTTP and as RPC middleware
│   ├── workspace-header.ts  WorkspaceHeader, the X-Workspace header the bearer verifier reads, and its router middleware
│   └── handlers.ts
├── workspaces/            the tenants
│   ├── Workspaces.ts      contract: Workspace, the public getStatus
│   ├── registry.ts        WorkspaceRegistry: the workspaces and their suspension
│   └── handlers.ts
├── issues/
│   ├── Issues.ts          contract: schemas, errors, five actions, exportIssues, issue.changed
│   ├── store.ts           IssueStore, scoped by workspace, and its changes
│   ├── write-limit.ts     the write and export limits, wrapped around handlers
│   ├── handlers.ts        Action.implement over the store
│   ├── export.ts          exportIssues: a stream, with progress
│   ├── events.ts          issue.changed: a log source fed by the store's changes
│   ├── guide.ts           a native MCP resource and prompt
│   └── assistant.ts       the actions as a model's Toolkit, with approval
├── assistant/             the model loop, served: a turn per request
│   ├── Assistant.ts       contract: a turn, askAssistant and answerAssistant
│   ├── approvals.ts       open approval requests from the chat history
│   ├── conversations.ts   Conversations: each member's Chat, one turn at a time, ended where a turn fails
│   ├── demo-model.ts      DEMO ONLY: a scripted model
│   └── handlers.ts        the loop, approvals across requests, what a turn reports
├── attachments/
│   ├── Attachments.ts     contract: an image in an input and in a success
│   ├── store.ts
│   ├── handlers.ts
│   └── download.ts        GET /attachments/:id, the host's own route, for the web app
├── admin/                 the operators, a second audience
│   ├── Admin.ts           contract: Operator, the OperatorKey descriptor, three actions
│   ├── grants.ts          Grants: what each operator may do
│   ├── authorize.ts       the operators' rule, built from Grants
│   ├── keys.ts            DEMO ONLY: the operator keys
│   ├── authenticate.ts    Authentication.layer for OperatorKey
│   └── handlers.ts
├── Actions.ts             which actions each surface gets
├── Api.ts                 the two HTTP bindings
├── Rpc.ts                 the RPC binding
├── config.ts              what a deployment sets
├── request-policy.ts      each port's Host and Origin policy
├── cors.ts                CORS for the browser clients
├── routes.ts              every surface of both ports, and the builders they share
├── memory.ts              DEMO ONLY: the services in memory
├── server.ts              entrypoint: both ports, the rpcs over a WebSocket
├── stdio.ts               entrypoint: MCP for a local agent
├── cli.ts                 entrypoint: the members' commands, calling the server
├── ops.ts                 entrypoint: the operators' console, in process
├── agent.ts               entrypoint: the assistant
├── seed.ts                entrypoint: an Effect program calling the API
├── sdk.ts                 entrypoint: a promise client
└── browser.ts             entrypoint: the web app's RPC client
test/
├── routes.test.ts         the two ports: their own routes, over shared builders and services
├── request-policy.test.ts raw requests to each port as a web handler
├── issues/                in process, with Action.client; the assistant's tools; the export over
│                          HTTP and RPC; issue.changed in process and by webhook
├── assistant/             the assistant over HTTP, with a scripted model
├── support/               the scripted model; the services the public routes need in memory
├── identity/              what authentication adds: tokens over HTTP, sessions over RPC
├── attachments/           images over HTTP and MCP; the download route
└── admin/                 the operators' grants; the trusted operator
```

## Where to look

| To see | Read |
| --- | --- |
| How one request is authenticated, placed in a tenant, authorized | `src/identity/authenticate.ts`, `src/identity/workspace-header.ts`, `src/identity/authorize.ts`, `src/routes.ts` |
| Two audiences on two ports over one set of services | `src/server.ts`, `src/routes.ts`, `test/routes.test.ts` |
| Which actions the member routes serve and which become MCP tools | `src/Actions.ts`, `src/routes.ts` |
| A limit before decoding and a limit in the handlers | `src/identity/quota.ts`, `src/issues/write-limit.ts` |
| An image for a model and a client (an action), and for a page (a route) | `src/attachments/` |
| A caller the host names itself | `src/stdio.ts`, `src/ops.ts`, `src/agent.ts` |
| A model loop behind a route, approvals answered in a later request | `src/assistant/handlers.ts`, `src/routes.ts` |
| What to test in process and what over the wire | `test/issues/issues.test.ts`, `test/routes.test.ts` |

## Index

Each export and option the example uses, and where. A symbol in parentheses is the name to search for in the file.

### Action

| Export or option | File |
| --- | --- |
| `make`: `input`, `success`, `error`, `readOnly` | `src/issues/Issues.ts` |
| `make`: `caller: Action.Anyone`, a public action | `src/workspaces/Workspaces.ts` (`GetStatus`) |
| `make`: `caller`, an identity service | `src/identity/Identity.ts` (`CurrentMember`, `WhoAmI`) |
| `make`: `mcp` (`title`, hints) | `src/issues/Issues.ts` (`CreateIssue`, `CloseIssue`) |
| `make`: no `input` | `src/identity/Identity.ts` (`WhoAmI`) |
| `make`: an optional and a defaulted input field | `src/issues/Issues.ts` (`ListIssues`) |
| `make`: errors with `httpApiStatus` | `src/issues/Issues.ts` (`IssueNotFound`, `RateLimited`) |
| `make`: a shared error list | `src/issues/Issues.ts` (`IssueWriteErrors`), `src/attachments/Attachments.ts` |
| `make`: an option bundle, spread | `src/issues/Issues.ts` (`change`), `src/admin/Admin.ts` (`onWorkspace`) |
| `make`: `progress`, and `Stream`, a success answering a stream | `src/issues/Issues.ts` (`ExportIssues`) |
| A handler returning a `Stream`, reporting progress | `src/issues/export.ts` |
| `Image`, in a success and in an input | `src/attachments/Attachments.ts` |
| `byName` | `src/issues/guide.ts` (`tools`) |
| `implement`: one action, a plain handler | `src/identity/handlers.ts` |
| `implement`: one action, a builder | `src/workspaces/handlers.ts` |
| `implement`: several actions sharing a builder | `src/issues/handlers.ts` |
| Startup services and per-request services | `src/issues/handlers.ts` |
| A rate limit in handlers, shared by several | `src/issues/write-limit.ts`, `src/issues/handlers.ts`, `src/attachments/handlers.ts` |
| `implement`: `authorize`, a rule from `readOnly` | `src/issues/handlers.ts`, `src/identity/authorize.ts` |
| `implement`: `authorize`, an Effect building it | `src/admin/handlers.ts`, `src/admin/authorize.ts` |
| `allowAll` | `src/identity/handlers.ts` |
| `Forbidden` with `scopes`, and without | `src/identity/authorize.ts`, `src/admin/authorize.ts` |
| `Unauthenticated` | `src/identity/directory.ts`, `src/admin/authenticate.ts` |
| `InvalidInput` with `issues`, from a handler | `src/attachments/handlers.ts` |
| `layer`, one builder run for an implementation two ports serve | `src/routes.ts` (`builders`), `src/server.ts`, `test/routes.test.ts` |
| `client` | `src/agent.ts`, `test/issues/issues.test.ts` |
| `Any`, an authorizer's parameter | `src/identity/authorize.ts` |
| `Principal`, a stable id per workspace and member | `src/identity/Identity.ts` (`CurrentMember.principal`) |

### Authentication

| Export or option | File |
| --- | --- |
| `make`, Bearer, with a declared `error` (503) | `src/identity/Identity.ts` (`Login`, `IssuerUnavailable`) |
| `make`: `security`, a record of a Bearer token and a cookie | `src/identity/Identity.ts` (`Login`) |
| `make`: `security`, an API key in a header | `src/admin/Admin.ts` (`OperatorKey`) |
| `layer`, a verifier built from startup services | `src/identity/authenticate.ts` |
| `layer`, a plain verifier | `src/admin/authenticate.ts` |
| `layer`: an Effect building `verify` and its `protectedResource` from `Config` | `src/identity/authenticate.ts` (`authenticate`), `src/config.ts` |
| `ProtectedResource` | `src/identity/authenticate.ts` |
| A request service the verifier reads, and its order | `src/identity/workspace-header.ts`, `src/routes.ts` (`publicRoutes`) |
| `protect`, a route of the host's own | `src/attachments/download.ts` |
| A trusted identity no verifier returns | `src/admin/Admin.ts`, `src/admin/authenticate.ts`, `src/ops.ts` |
| A verifier's declared error over MCP | `test/identity/identity.test.ts` |
| A test replacing a verifier's service | `test/identity/identity.test.ts` (`issuerDown`) |

### Event

| Export or option | File |
| --- | --- |
| `make`: `description`, `input` that filters and shapes, `payload`, `caller` | `src/issues/Issues.ts` (`IssueChanged`) |
| `implement`: a log source fed by a keyed `emit`, `key` reading the caller, `match`, `transform`, `maxAge` | `src/issues/events.ts` |
| `implement`: `authorize`, one rule for actions and events | `src/issues/events.ts`, `src/identity/authorize.ts` |
| `watch` in process, `Forbidden` for a subscriber | `test/issues/events.test.ts` |

### Webhook

| Export or option | File |
| --- | --- |
| `layer`, for MCP and HTTP alike | `src/routes.ts` (`publicRoutes`) |
| The `Dns` delivery needs, and a test's `Fetch` | `src/server.ts`, `test/support/services.ts` |
| A delivery, as the subscriber sees it | `test/issues/events.test.ts` |

### ActionHttp

| Export or option | File |
| --- | --- |
| `make`: `prefix`, `authentication`, `error` | `src/Api.ts` (`Http`) |
| A second binding for a second identity | `src/Api.ts` (`AdminHttp`) |
| One action in two bindings | `src/Api.ts` (`GetStatus`), `src/routes.ts` (`adminRoutes`) |
| `layer`: `contracts` | `src/routes.ts` (`api`) |
| `layer`: `middleware` | `src/routes.ts` (`api`), `src/identity/quota.ts` (`HttpQuota`) |
| `Http.api`, `Http.prefix`: the OpenAPI document and Swagger UI | `src/routes.ts` (`documentation`) |
| A request body limit | `src/server.ts` |
| Two `HttpRouter.serve`, what they share provided outside both | `src/server.ts` |
| `client`: `baseUrl`, `transformClient` | `src/seed.ts` |
| `fetchClient` | `src/sdk.ts` |
| Declared errors handled by tag | `src/seed.ts`, `src/sdk.ts` |
| An event at `events/<name>`, polled or streamed | `src/Api.ts` |
| `layer`: an event given to one layer of a binding | `src/routes.ts` (`IssueChanged`, `api`) |
| A stream action's route and method, with `onProgress` | `test/issues/export.test.ts` |
| An event's `subscribe` route | `test/issues/events.test.ts` |

### RequestPolicy

| Export or option | File |
| --- | --- |
| `make`: `publicUrl`, `allowedOrigins`, one policy for each port | `src/request-policy.ts` |
| `middleware` on every route but the health probe, before authentication | `src/routes.ts` (`publicRoutes`, `adminRoutes`), `src/server.ts` (`socket`) |

### ActionMcp

| Export or option | File |
| --- | --- |
| `layerHttp`, public and protected tools together | `src/routes.ts` (`mcp`) |
| `layerHttp`: `authentication`, `instructions` | `src/routes.ts` (`mcp`) |
| `layerHttp`: `contracts`, a subset of member actions and the event | `src/routes.ts` (`mcp`), `src/Actions.ts` (`Tools`) |
| `layerHttp`: `allowedOrigins` | `src/routes.ts` (`mcp`) |
| `layerHttp`: `features`, a resource and a prompt | `src/routes.ts` (`mcp`), `src/issues/guide.ts` |
| CORS for a browser MCP client | `src/cors.ts` |
| `runStdio`, the host naming the caller | `src/stdio.ts` |
| An image block from a media field | `src/attachments/Attachments.ts` (`GetAttachment`) |
| `client`: `transformClient` | `test/attachments/attachments.test.ts` |
| `client`, decoding an image | `test/attachments/attachments.test.ts` |
| `client`: `authentication`, a verifier's error | `test/identity/identity.test.ts` |
| `request`: `headers` | `test/attachments/attachments.test.ts` |
| `layerHttp`: an event, polled, streamed or by webhook | `src/routes.ts` (`mcp`) |

### ActionRpc

| Export or option | File |
| --- | --- |
| `make`: `authentication`, `error` | `src/Rpc.ts` |
| `layer`: `middleware` | `src/routes.ts` (`rpc`), `src/identity/quota.ts` (`RpcQuota`) |
| A WebSocket protocol | `src/server.ts` (`socket`) |
| `socketClient`, over a WebSocket | `src/browser.ts` |
| A credential per message | `test/identity/session.test.ts` (`as`) |
| An event as a stream rpc | `src/Rpc.ts` |
| A stream action's method | `test/issues/export.test.ts` |

### ActionToolkit

| Export or option | File |
| --- | --- |
| `make`: `contracts`, `needsApproval` (a boolean rule) | `src/issues/assistant.ts` |
| `toolkit` given to `LanguageModel` | `src/issues/assistant.ts` (`triage`) |
| `layer`, and the caller per turn | `src/agent.ts` |
| `toolkit` and the model yielded in a builder | `src/assistant/handlers.ts` |
| `layer` provided to the routes | `src/routes.ts` (`assistantTools`) |
| An approval answered in a later request | `src/assistant/approvals.ts`, `src/assistant/handlers.ts` |
| `tools.handle`, a call made by hand | `test/issues/assistant.test.ts` |

### ActionCli

| Export or option | File |
| --- | --- |
| `remote`: `name`, `commands`, `connection` | `src/cli.ts` |
| `commands`: `stdin`, `positional`, `aliases`, `render`, `name`, `description` | `src/cli.ts` |
| Connection options from `Config`, with optional credentials | `src/cli.ts` |
| `make`, with a trusted identity the host supplies | `src/ops.ts` |
| `logToStderr` | `src/cli.ts`, `src/ops.ts`, `src/stdio.ts` |
| `render` of each element of a stream action | `src/cli.ts` (`exportIssues`) |
| `watch <event>`, derived from the binding | `src/cli.ts` |

### Testing

| Export or option | File |
| --- | --- |
| `layer(routes)` | `test/identity/identity.test.ts` |
| `layer(routes)`, twice, over shared builders | `test/routes.test.ts` (`shared`) |
| Host and Origin checks with `HttpRouter.toWebHandler` | `test/request-policy.test.ts` |
| RPC in memory, over Effect's HTTP protocol | `test/identity/session.test.ts` |
| A service the test and the routes both read | `test/identity/session.test.ts` (`served`) |
| A test replacing one service | `test/identity/identity.test.ts` (`servedWith`) |
| `Action.client`, a caller per call | `test/issues/issues.test.ts` |
| A scripted `LanguageModel` | `test/issues/assistant.test.ts`, `test/support/scripted.ts` |
| A test replacing the model the routes are given | `test/assistant/assistant.test.ts` (`served`) |
| An error's message asserted beside its fields | `test/identity/identity.test.ts` |

## Not shown

Left out because this application has no honest place for them:

- A policy's `allows`, for a request the router never routes, such as a Worker's `fetch`.
- `Authentication.admit` and `refusalResponse`. They serve a caller the router never routes, such as a Node `upgrade` handler. Every caller here is routed: the socket is Effect's own WebSocket route, authenticated per message.
- A descriptor with `HttpApiSecurity.basic`, and an API key in the query.
- `Action.implement` with a plain record of handlers: every implementation of several actions here has a builder. `implementation.contracts`, the `contracts` option of `Action.client` and `mcp._meta`.
- `ActionCli.command` and `remoteCommand`, one action as one command; `make`'s and `remote`'s `contracts`. Both CLIs here are aggregates of every action, and the remote one reads its connection options from `Config`. `subcommands` and `toUserError`, a command written by hand: [notes-service](../notes-service/) has two.
- `ActionRpc.layer`'s `contracts` and `ActionRpc.client`'s options.
- A binding's other fields, `Http.actions`, `Http.error` and `Http.authentication`.
- `ActionMcp`'s `path`, `description`, `websiteUrl`, `icons`, `extensions`, `allowSubscriptions` and `requestScoped` ([notes-service](../notes-service/) has it), and `McpCallError`; `fetchClient`'s `fetch`.
- `needsApproval` as an Effect reading the caller: the rule here is a boolean of the action.
- `Action.InvalidInput.fromSchemaError`, the `Action.Refusal` and `Action.BuiltIn` schemas, and the helper types: `Action.Issue`, `Errors`, `Handlers`, `Client`, `AnyImplementation`, `BuildServices`, `ActionHttp.Client`, `Authentication.Any`.
- A handler sending MCP notifications through `McpServer.McpServer`, and one reading `McpSchema.McpRequestContext`.
- An event's `check` or `current` source and `subscription`, and a watch's `resume` and `mode`; and `Webhook.delivery`, `layerReceiver` and `persist`: [build-events](../build-events/) has them. No example sets a `subscription`'s `lease` or an occurrence's `timestamp`: the defaults (5 minutes, and when the occurrence arrived) serve both.
- A tenant taken from a subdomain. The workspace is a header, so the OAuth resource the server publishes is one fixed URL.
