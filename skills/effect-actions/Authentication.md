# Authentication

How a remote caller proves the identity a protected action declares. `Authentication.make` declares it, as a browser-safe descriptor; `Authentication.layer` is that descriptor's provider, running the verifier you write. Verifying a token, login and consent stay in the application.

A message the library throws says its fix; for a compiler diagnostic or Effect's own error, search [Authentication-failures.md](Authentication-failures.md). For one symbol, `grep -rn <symbol> node_modules/@gjermundgaraba/effect-actions/dist/`: each declaration's JSDoc carries its rules and gotchas, and this page only what an example cannot show.

## Declare how callers sign in

A protected action declares its identity service, `caller: CurrentUser` ([Action.md](Action.md#say-who-may-call-an-action)). Declare the descriptor beside that service, in the contract file every client of the binding imports:

```ts example=notes-service/src/identity/Identity.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Context, Schema } from "effect";

export const scopes = { read: "notes:read", write: "notes:write" } as const;

export const Scope = Schema.Literals([scopes.read, scopes.write]);

export interface User {
  readonly id: string;
  readonly scopes: ReadonlyArray<typeof Scope.Type>;
}

export class CurrentUser extends Context.Service<CurrentUser, User>()(
  "notes-service/CurrentUser"
) {}

export const Login = Authentication.make("notes-service.Login", CurrentUser, {
  principal: (user) => user.id,
});

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the credential identifies and which scopes it holds.",
  success: { id: Schema.String, scopes: Schema.Array(Scope) },
  readOnly: true,
  caller: CurrentUser,
});
```

Name it in every binding and MCP endpoint that serves a protected action: an HTTP binding ([notes-service/src/Api.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/Api.ts)), an MCP endpoint ([notes-service/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/routes.ts)) and an RPC binding ([live-rpc/src/Rpc.ts](node_modules/@gjermundgaraba/effect-actions/examples/live-rpc/src/Rpc.ts)); a local surface takes none ([Action.md](Action.md#say-who-may-call-an-action)). The name's rules are on `Authentication.make`, the scheme's on `Authentication.Options.security`; several credentials for one identity, one record of schemes, are in [kitchen-sink/src/identity/Identity.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/Identity.ts). Its `principal` names the stable id of an identity, which a surface keys each caller's [event](Event.md) subscriptions and idempotency keys by; what it must tell apart is on `Authentication.Options.principal`. A descriptor of protected events delivered by webhook may also give a `schema`, which keeps an identity past a restart, on `Authentication.Options.schema`: [build-events/src/identity/Identity.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/identity/Identity.ts).

- **Protecting an action that tests already call breaks them**, at compile time ([Testing-failures.md](Testing-failures.md), [Authentication-failures.md](Authentication-failures.md#types-and-startup)), and a call over HTTP without a credential gets `Unauthenticated` at run time.

## Verify credentials

Write the verifier in a server-only module, give it to `Authentication.layer` and provide that layer as [notes-service/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/routes.ts) does. What the verifier takes, fails with and must check itself is on `Authentication.Verify`; where its layer goes, on `Authentication.layer`.

```ts example=notes-service/src/identity/verifier.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Config, Effect, Redacted } from "effect";

import { Login, scopes } from "./Identity.js";
import { demoUsers } from "./users.js";

const isToken = (token: string): token is keyof typeof demoUsers =>
  Object.hasOwn(demoUsers, token);

const verify = (token: Redacted.Redacted) => {
  const name = Redacted.value(token);

  return isToken(name)
    ? Effect.succeed(demoUsers[name])
    : Effect.fail(
        new Action.Unauthenticated({ message: "Unknown demo token." })
      );
};

export const authenticate = Authentication.layer(Login, verify, {
  protectedResource: Effect.map(
    Config.String("PUBLIC_URL").pipe(
      Config.withDefault("http://localhost:3000")
    ),
    (url) =>
      ({
        resource: `${url}/mcp`,
        authorizationServers: ["https://auth.example.com"],
        scopesSupported: [scopes.read, scopes.write],
        scopesRequired: [scopes.read],
      }) satisfies Authentication.ProtectedResource
  ),
});
```

For a verifier built from startup services, see `authenticate` in [kitchen-sink/src/identity/authenticate.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/authenticate.ts); for a failure that is not the caller's, the built-in `Action.Unavailable`, which a verifier may fail with undeclared, or a declared error of its own, as `Authentication.Options.error` says and `IssuerUnavailable` in [kitchen-sink/src/identity/Identity.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/Identity.ts) shows; to test as a signed-in caller, [Testing.md](Testing.md#test-as-a-signed-in-caller). What each surface answers a missing or refused credential with is on `Action.Unauthenticated` and `Action.Forbidden`, as [kitchen-sink/test/identity/identity.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/test/identity/identity.test.ts) asserts, status and challenge included.

## Publish OAuth discovery

For an MCP endpoint whose users sign in through OAuth, give the Bearer descriptor's `layer` a `protectedResource`, as the verifier above does. Its rules are on `Authentication.LayerOptions.protectedResource` and on each field of `Authentication.ProtectedResource`; [kitchen-sink/test/identity/identity.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/test/identity/identity.test.ts) asserts the discovery it serves. To restrict who reads it, see [Run a request policy before authentication](Authentication-advanced.md#run-a-request-policy-before-authentication).

### Step up for a scope

To have an OAuth client sign in again, or re-authorize with more scopes, fail the authorizer, a handler or the verifier with `Action.Unauthenticated`, or with `Action.Forbidden` naming `scopes` ([notes-service/src/identity/authorize.ts](node_modules/@gjermundgaraba/effect-actions/examples/notes-service/src/identity/authorize.ts)); `inService` in [kitchen-sink/src/identity/authenticate.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/authenticate.ts) refuses with none. What each answers on each surface, and when to name scopes, are on those two classes.
