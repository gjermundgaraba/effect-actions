# Action

`Action.make` defines a contract: what an action takes and answers, whether it changes anything, and who may call it. `Action.implement` binds contracts to handlers, behind an authorizer. Every surface takes the implementation it returns, or a list of them, and `Action.client` calls one in process.

A message the library throws says its fix; for a compiler diagnostic or Effect's own error, search [Action-failures.md](Action-failures.md). For one symbol, `grep -rn <symbol> node_modules/@gjermundgaraba/effect-actions/dist/`: each declaration's JSDoc carries its rules and gotchas, and this page only what an example cannot show. An action reporting progress or answering a stream is on [Action-streams.md](Action-streams.md); what happens apart from a call, which a subscriber watches, is an event type, on [Event.md](Event.md).

## Define a contract

One `Action.make` per action, in the domain's contract file. Export the domain's actions as one `as const` list ([notes-service/src/notes/Notes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/notes/Notes.ts)): `implement` and every surface take lists.

```ts example=quickstart/src/greeting/Greeting.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Schema } from "effect";

export const Greet = Action.make("greet", {
  description: "Greet someone by name.",
  input: { name: Schema.String },
  success: Schema.String,
  readOnly: true,
  caller: Action.Anyone,
});
```

[notes-service/src/notes/Notes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/notes/Notes.ts) adds declared errors with their statuses, described fields and the list; [kitchen-sink/src/issues/Issues.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/issues/Issues.ts) uses every option. The rules of each option, `input`'s optional fields and `error`'s tags included, are on `Action.Options`; where an action must be listed to be served, and matching by object identity, are on `Action.make`. The list each surface takes lives in one file beside the contracts ([kitchen-sink/src/Actions.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/Actions.ts)).

- **List an action as a tool only where a model may hold what it takes and returns.** A tool call passes both through the model's context, and `ActionToolkit`, through Effect's toolkit, records its arguments on the current span, a `Schema.Redacted` value included, where `Toolkit.RecordToolArguments` is `true`, which also records an MCP tool call's arguments on its request span.

## Say who may call an action

`caller: Action.Anyone` makes a public action; an identity service, `caller: CurrentUser`, a protected one, whose identity a remote surface gets by authenticating the request ([Authentication.md](Authentication.md#declare-how-callers-sign-in)) and a local surface, which has no one to authenticate, from the host ([ActionToolkit.md](ActionToolkit.md#name-the-caller), [ActionCli.md](ActionCli.md#name-the-caller), [ActionMcp.md](ActionMcp.md#serve-tools-over-stdio)).

`CurrentUser` is declared in [notes-service/src/identity/Identity.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/identity/Identity.ts), and a public action in [notes-service/src/status/Status.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/status/Status.ts). The rules of an identity, never provided at startup, are on `Action.Options.caller`; a test sends each caller's credential instead ([Testing.md](Testing.md#test-as-a-signed-in-caller)).

- **One protected contract serves callers with a token over HTTP and a local host without one**, never a public copy of it: the host provides the caller around `runStdio` ([notes-service/src/stdio.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/stdio.ts)); a second audience is `Operator` in [kitchen-sink/src/admin/Admin.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/admin/Admin.ts).

## Implement actions

`Action.implement` binds a handler to one action, or a record of handlers keyed by name to a list. Either may instead be a builder: an Effect returning the handler or the record, whose services are startup services. What a handler yields per call, the caller first, is a request-time requirement.

```ts example=notes-service/src/notes/handlers.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect } from "effect";

import { authorize } from "../identity/authorize.js";
import { CurrentUser } from "../identity/Identity.js";
import { Notes } from "./Notes.js";
import { NoteStore } from "./store.js";

export const notes = Action.implement(
  Notes,
  Effect.gen(function* () {
    const store = yield* NoteStore;

    return {
      listNotes: () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser;
          const owned = yield* store.list(user.id);

          return { notes: owned.map(({ id, title }) => ({ id, title })) };
        }),
      getNote: ({ id }) =>
        Effect.flatMap(CurrentUser, (user) => store.get(user.id, id)),
      createNote: ({ title, body }) =>
        Effect.flatMap(CurrentUser, (user) =>
          store.create(user.id, title, body)
        ),
      updateNote: ({ id, body, revision }) =>
        Effect.flatMap(CurrentUser, (user) =>
          store.update(user.id, id, body, revision)
        ),
      deleteNote: ({ id }) =>
        Effect.flatMap(CurrentUser, (user) => store.remove(user.id, id)),
      importNotes: ({ notes: imported }) =>
        Effect.map(
          Effect.flatMap(CurrentUser, (user) =>
            store.createAll(user.id, imported)
          ),
          (created) => ({ notes: created })
        ),
    };
  }),
  { authorize }
);
```

A plain handler, no builder, is [quickstart/src/greeting/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/quickstart/src/greeting/handlers.ts). The builder's rules, once per layer graph, a scope per call, passing the builder to `implement` itself, calling through `Action.client` and never the function you passed, are on `Action.implement`.

- **One implementation may hold public and protected actions**, and actions only some surfaces serve: group by domain.
- **Leave a handler's `Effect.fn` unnamed** unless you need handler-only timing. The span named after the action covers authorization, the handler and call cleanup, carrying `action.name` and `action.read_only` on it and its logs. A declared error, `Action.Unauthenticated` and `Action.Forbidden` included, is an answer, not a fault: the action span ends without failing and names the error's `_tag` in `error.type` (`_OTHER` for an error without one), so a backend can still find declared answers, while the caller still receives the error; a defect or an interruption fails it. A span the error passes through on its way out, such as a named `Effect.fn` or an `ActionRpc` server span, still fails. Credential verification and input decoding run before it, so a request they reject has no action span; response encoding runs after it, so it can fail after a successful one.

## Authorize calls

An implementation holding a protected action states `{ authorize }`: a function of the called action that succeeds, or fails with a refusal; no surface has a policy of its own. An implementation of public actions alone takes none ([notes-service/src/status/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/status/handlers.ts)).

```ts example=notes-service/src/identity/authorize.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect } from "effect";

import { CurrentUser, scopes } from "./Identity.js";

export const authorize = Effect.fn("authorize")(function* (action: Action.Any) {
  const scope = action.readOnly ? scopes.read : scopes.write;
  const user = yield* CurrentUser;

  if (!user.scopes.includes(scope)) {
    return yield* new Action.Forbidden({
      message: `Requires ${scope}.`,
      scopes: [scope],
    });
  }
});
```

Actions under another rule go in another `Action.implement` with its own `authorize`, or `Action.allowAll`, not a branch on `action.name`. What a `Forbidden` with and without `scopes` answers on each surface is on `Forbidden`. Reading a store once, by an `authorize` that is an Effect returning the function, is [assistant/src/identity/authorize.ts](node_modules/@gjermundgaraba/effect-actions/examples/assistant/src/identity/authorize.ts); that rule, and that a limit is the handler's, are on `Action.implement`.

- **A caller the authorizer would refuse can still receive an `InvalidInput` describing the input's schema**, since input is decoded before the authorizer runs. To refuse or limit before decoding, use the layer's `middleware` ([ActionHttp.md](ActionHttp.md#split-a-binding-across-layers-and-add-middleware), [ActionRpc.md](ActionRpc.md#serve-the-rpcs)).
- **A limiter is a service the builder yields, apart from the store** ([kitchen-sink/src/issues/write-limit.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/issues/write-limit.ts), [kitchen-sink/src/memory.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/memory.ts)): state kept in a builder lasts only within one layer graph.
- **A check on one record belongs in the handler's data access** ([notes-service/src/notes/store.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/notes/store.ts)). So does a rule across callers, such as uniqueness.

## Fail with declared and built-in errors

A handler fails with the errors its action lists in `error`, and with the four built-in errors, `InvalidInput`, `Unauthenticated`, `Forbidden` and `Unavailable`. What a refusal answers on each surface is on `Action.Unauthenticated` and `Action.Forbidden`, and what `Unavailable`, the answer when the call could not be served now and its outcome is unknown, answers is on `Action.Unavailable`, which a caller tells apart with `Action.isUnavailable`, `Effect.catchIf(call, Action.isUnavailable, retryLater)`; what a declared error and bad input answer, on each surface's `layer`, `layerHttp`, `runStdio`, `make` or `command`; when to fail with `InvalidInput` yourself, on that class, as [kitchen-sink/src/attachments/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/attachments/handlers.ts) does.

- **Add the errors a module adds to every action it serves, a proxy's or a store's, to contracts written elsewhere with `Action.withErrors`**, `pipe(action, Action.withErrors([Throttled]))`, rather than restating each contract. It returns a new contract, which the module then implements and lists; its rules are on `Action.withErrors`.
- **Map a client's `HttpClientError` and `SchemaError` to one declared error a caller can act on** ([mcp-tools/src/platform/print-farm.ts](node_modules/@gjermundgaraba/effect-actions/examples/mcp-tools/src/platform/print-farm.ts)). As defects, a model reads only a generic text.
- **Internal failures are never sent** over HTTP, MCP and RPC: what reaches the log and the call's `ErrorReporter`s is on `ActionHttp.layer`, `ActionMcp.layerHttp` and `ActionRpc.layer`; a Toolkit and a CLI make a defect the call's.

## Answer a retried call once

A write a caller may send again, after a dropped connection or a timeout, names a string field of its input as its `idempotencyKey`, as `CreateNote` names `requestId` in [notes-service/src/notes/Notes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/notes/Notes.ts). The caller makes the key at random for the call and sends it again on each retry: a repeat with the same input is answered as the first call was, its handler run once, on every surface, since the key travels with the input. An implementation of such an action requires `Action.Idempotency` at startup, where the answers are kept: provide `Action.layerIdempotency` around the surfaces, as `Event.layerMemory` is provided, or `Stored.layerIdempotency` over the `SqlClient` `Stored.layerEvents` uses, to keep answers across restarts, such as in a cluster entity's `services`. What is kept, whose a key is, and what a repeat with another input answers, are on the option; why a crash after the handler's write runs a repeat again is on `Action.Idempotency`.

## Call actions in process

`Action.client(implementations)` gives the methods `ActionHttp.client` gives, for a job, an agent or a test, without a transport. It is acquired where builders live: [kitchen-sink/src/agent.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/agent.ts) in a scoped program, [notes-service/test/notes/in-process.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/test/notes/in-process.test.ts) under `it.effect`. The rules are on `Action.client`; testing with it is [Testing.md](Testing.md#test-an-implementation-in-process).

## Share one build across servers

Inside one `HttpRouter.serve` or one `Testing.layer`, a builder runs once, however many surfaces serve it, a toolkit's `layer` provided to the routes included. Each `HttpRouter.serve` is a layer graph of its own, the layers Effect builds together, each once, which shares nothing it builds with another graph: a builder's run, a built authorizer, or an in-memory store of yours.

- **With one server, put everything the process runs inside the layer it serves**, a job or an agent beside the routes included; why a job merged beside `HttpRouter.serve` is not enough is on `Action.layer`.
- **Otherwise, provide `Action.layer(implementations)` and the services they share above the server and its siblings**: a second server, a program beside it, several `Testing.layer`s. [kitchen-sink/src/server.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/server.ts) does it for two ports with the `builders` layer of [kitchen-sink/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/routes.ts), and [kitchen-sink/test/routes.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/test/routes.test.ts) with two `Testing.layer`s, asserting one run of a builder both ports serve. An entity is the exception: each entity id builds for itself, as `ActionEntity.layer` says.
- **Inside one layer graph, a builder runs with the services of whichever surface builds it first**, and services provided around one surface reach the others: provide startup services once, for every surface. Where two must differ is on `Action.layer`.
