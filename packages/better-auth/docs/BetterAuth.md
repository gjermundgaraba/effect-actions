# BetterAuth

How a Better Auth instance signs in the callers of protected actions. The package takes the instance, never its options, so any setup plugs in unchanged, its plugins included; the application writes one rule, how a session becomes its identity. Each declaration's JSDoc carries its rules and gotchas; this page shows the one way to wire it.

## Declare the credentials

A descriptor's `security` is `Contract.credentials()`: the session cookie, a Bearer token and an API key, as one record of schemes. Leave out with `false` what the instance does not accept. It declares `Contract.Unavailable` as its `error`, which `BetterAuth.layer` requires by type: a lookup that fails for any reason but the credential, such as the database, answers 503, never 401.

```ts example=better-auth-notes/src/identity/Identity.ts
import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Context, Schema } from "effect";

export interface User {
  readonly id: string;
  readonly email: string;
}

export class CurrentUser extends Context.Service<CurrentUser, User>()(
  "better-auth-notes/CurrentUser"
) {}

export const loginFor = (cookie?: string) =>
  Authentication.make("better-auth-notes.Login", CurrentUser, {
    security: Contract.credentials({ cookie }),
    error: Contract.Unavailable,
    principal: (user) => user.id,
  });

export const Login = loginFor();

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});
```

The cookie's name is a deployment fact: Better Auth puts `__Secure-` first over HTTPS and honours `advanced.cookiePrefix`. A client declares `Login`, with the default name, as its browser sends the cookie on its own; the server builds a descriptor of the same name from `BetterAuth.sessionCookie(instance)`, and its bindings from that one, as below.

## Serve the instance

`BetterAuth.Service` declares the instance as a service, or an Effect building it. Its `layer` awaits Better Auth's `$context`, so a bad secret or an unreachable database fails at startup; its `routes()` serve Better Auth's own endpoints, such as sign-up and sign-in, under its `basePath`. Here the instance runs on `BetterAuth.database`, the application's own `SqlClient`, as the next section says; any other Better Auth adapter plugs in the same way.

```ts example=better-auth-notes/src/identity/auth.ts
import { apiKey } from "@better-auth/api-key";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import { bearer, testUtils } from "better-auth/plugins";
import { Effect } from "effect";

const demoOptions = {
  baseURL: "http://localhost:3000",
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  emailAndPassword: { enabled: true },
  plugins: [bearer(), apiKey({ enableSessionForAPIKeys: true }), testUtils()],
};

export const demoCookie = BetterAuth.sessionCookie({ options: demoOptions });

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  Effect.map(BetterAuth.database, (database) =>
    betterAuth({ ...demoOptions, database })
  )
) {}
```

`BetterAuth.layer` is the descriptor's provider: it hands each request's headers to `getSession`, forwards the cookies Better Auth renews to the response, and gives the session to your identity rule, typed from the instance with every plugin's fields.

```ts example=better-auth-notes/src/identity/verifier.ts
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Auth, demoCookie } from "./auth.js";
import { loginFor } from "./Identity.js";

export const ServedLogin = loginFor(demoCookie);

export const authenticate = BetterAuth.layer(ServedLogin, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
```

Bind the actions with the served descriptor and provide the provider, as [better-auth-notes/src/routes.ts](../examples/better-auth-notes/src/routes.ts) does for `ActionHttp`, `ActionMcp` and the instance's routes.

## One database

`BetterAuth.database` is a Better Auth adapter on the application's `SqlClient`, SQLite, Postgres or MySQL, so Better Auth's tables live beside the application's, in one database. A call through the service's `api` runs on the caller's fiber: inside `sql.withTransaction`, a sign-up and the application's own writes commit or roll back together. `Auth.migrate` creates Better Auth's tables at startup, for its options and plugins, and fails with `SchemaDrift` when a table holds a column Better Auth cannot write.

```ts example=better-auth-notes/src/server.ts
import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";

import { Auth } from "./identity/auth.js";
import { layerNoteStore } from "./platform/notes.js";
import { routes } from "./routes.js";

const demoListen = { host: "127.0.0.1", port: 3000 };

const demoDatabase = SqliteClient.layer({ filename: "better-auth-notes.db" });

HttpRouter.serve(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provide(layerNoteStore),
  Layer.provide(demoDatabase),
  Layer.provide(NodeHttpServer.layer(createServer, demoListen)),
  Layer.launch,
  NodeRuntime.runMain()
);
```

The notes' store, [better-auth-notes/src/platform/notes.ts](../examples/better-auth-notes/src/platform/notes.ts), runs on the same `SqlClient`. Call Better Auth through `api`, not `instance.api`, wherever a transaction may be open: `BetterAuth.database`'s gotchas say what runs outside it.

## Which credential wins

effect-actions decodes the first scheme declared whose credential a request presents, and hands Better Auth every header; Better Auth's own precedence then decides. With `bearer()`, a token whose signature fails falls back to the session cookie sent with it, so a request with a good cookie and a forged token succeeds as the cookie's user. To resolve something else, such as an OAuth access token, give `BetterAuth.layer` a `lookup`, which replaces `getSession`.

A session renews through `ActionHttp`, `ActionMcp` and `protect`; over `ActionRpc` no renewed cookie reaches the client.

## Test as a signed-in user

`Testing.signedIn` saves a user and opens a session through Better Auth's `testUtils()` plugin, which the instance must run: give a client its `headers`, the cookie, or its `token` as a Bearer token. Better Auth reads the wall clock, not `TestClock`.

```ts example=better-auth-notes/test/routes.test.ts
import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { Http } from "../src/Api.js";
import { Auth } from "../src/identity/auth.js";
import { WhoAmI } from "../src/identity/Identity.js";
import { Notes } from "../src/notes/Notes.js";
import { layerNoteStore } from "../src/platform/notes.js";
import { routes } from "../src/routes.js";

const served = CoreTesting.layer(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provide(layerNoteStore),
  Layer.provide(SqliteClient.layer({ filename: ":memory:" }))
);

describe("the notes, signed in with Better Auth", () => {
  it.effect("refuses a caller with no session", () =>
    Effect.gen(function* () {
      const anyone = yield* ActionHttp.client(Http);

      expect(yield* Effect.flip(anyone.whoAmI())).toBeInstanceOf(
        Action.Unauthenticated
      );
    }).pipe(Effect.provide(served))
  );

  it.effect(
    "serves one user's notes to their cookie over HTTP and their token over MCP",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const http = yield* ActionHttp.client(Http, {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.setHeaders(ada.headers)
          ),
        });

        const mcp = yield* ActionMcp.client([...Notes, WhoAmI], {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(ada.token)
          ),
        });

        const note = yield* http.createNote({ title: "Plan" });

        expect(yield* mcp.listNotes()).toStrictEqual([note]);
        expect(yield* mcp.whoAmI()).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });
      }).pipe(Effect.provide(served))
  );
});
```
