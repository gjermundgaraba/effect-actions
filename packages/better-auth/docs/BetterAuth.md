# BetterAuth

How a Better Auth instance signs in the callers of protected actions. The package takes the instance, never its options, so any setup plugs in unchanged, its plugins included; the application writes one rule, how what a credential resolves to becomes its identity. Each declaration's JSDoc carries its rules and gotchas; this page shows the one way to wire it.

## Declare the credentials

A descriptor's `security` names the credentials the instance accepts as a record of Effect's native schemes: the session cookie, a Bearer token and an API key in the header its API key plugin reads. A scheme resolves through `getSession`, as Better Auth's plugins decide, unless the provider gives it a lookup of its own, such as an OAuth access token's. Declare only what the instance accepts. OpenAPI lists each scheme. Cookie and header API keys add no challenge to a 401. A browser-safe contracts package declaring the descriptor needs only the core package. A lookup that fails for any reason but the credential, such as the database, is the built-in `Action.Unavailable`, a 503, never a 401, and needs no declaring.

```ts example=better-auth-notes/src/identity/Identity.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Context, Schema } from "effect";
import { HttpApiSecurity } from "effect/http-api";

export interface User {
  readonly id: string;
  readonly email: string;
}

export class CurrentUser extends Context.Service<CurrentUser, User>()(
  "better-auth-notes/CurrentUser"
) {
  static principal(user: User) {
    return user.id;
  }
}

export const Login = Authentication.make(
  "better-auth-notes.Login",
  CurrentUser,
  {
    security: {
      session: HttpApiSecurity.apiKey({
        in: "cookie",
        key: "better-auth.session_token",
      }),
      bearer: HttpApiSecurity.bearer,
      key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
    },
  }
);

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});
```

The cookie's name is a deployment fact: Better Auth puts `__Secure-` first over HTTPS and honours `advanced.cookiePrefix`. `BetterAuth.layer` reads the cookie under the instance's name, so the client and the server share `Login` as declared. The API key's header is `Login`'s alone: the instance gives `apiKey()` `BetterAuth.apiKeyGetter`, which reads a key only from the request `BetterAuth.layer`'s lookup builds, as below.

## Serve the instance

Pass the instance returned by `betterAuth(...)` directly so TypeScript keeps its plugin endpoints and session fields. If you wrap it, preserve `$context` with its string `baseURL`. The same `BetterAuth.Instance` works with `OAuth.accessToken`.

`Auth.layer` builds the instance and awaits its `$context`. Use `Auth.routesFor` to choose which endpoints callers can reach, as [the notes server](../examples/better-auth-notes/src/routes.ts) does. The names include the plugins configured on the instance. Use `Auth.routes` when every endpoint should be public. Provide `Auth.layer` to the route layer.

For a narrower route, such as GET for a single provider's callback, resolve `const { handler } = yield* Auth` inside `Layer.unwrap` and register it with `HttpRouter.add("GET", "/api/auth/callback/github", handler)`. Each request supplies its own headers and context.

Write Better Auth's hooks and callbacks, such as `databaseHooks`, email senders and plugin callbacks, as Effects: yield `BetterAuth.callback<R>()` in the Effect building the instance, and wrap each with the `run` it gives. A callback runs with the services the instance was built with, `R`, overlaid with the request's when Better Auth calls it during one; `BetterAuth.HookRefusal` answers the caller 403 with its code, as a `before` hook refusing a sign-up, which then saves no user.

```ts example=better-auth-notes/src/platform/better-auth.ts
import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { jwt } from "better-auth/plugins";
import { Effect } from "effect";

import { NoteStore } from "../notes/store.js";

const demoUrl = "http://localhost:3000";

export const serverResource = `${demoUrl}/`;

const demoOptions = {
  baseURL: demoUrl,
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  emailAndPassword: { enabled: true },
  plugins: [
    apiKey({
      customAPIKeyGetter: BetterAuth.apiKeyGetter,
      enableSessionForAPIKeys: true,
      rateLimit: { timeWindow: 60_000, maxRequests: 120 },
    }),
    jwt(),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["notes"],
      resources: [serverResource],
      clientRegistrationDefaultResources: [serverResource],
      customAccessTokenClaims: ({ user }) => ({ email: user?.email }),
    }),
  ],
} satisfies BetterAuthOptions;

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  Effect.gen(function* () {
    const run = yield* BetterAuth.callback<NoteStore>();
    const database = yield* BetterAuth.database;

    return betterAuth({
      ...demoOptions,
      database,
      databaseHooks: {
        user: {
          create: {
            after: run((user) =>
              NoteStore.use((store) =>
                Effect.asVoid(store.create(user.id, "Welcome"))
              )
            ),
          },
        },
      },
    });
  })
) {}
```

`BetterAuth.layer` is the descriptor's provider: it hands each request to the lookup of the scheme it chose, `getSession` unless `lookup` names one, forwards the cookies Better Auth renews to the response, and gives your one identity rule `{ scheme, found }`: the scheme's name and what its lookup found, the session typed from the instance with every plugin's fields, or an access token's claims. Matching on `scheme` maps both to the same user. Here the Bearer scheme takes OAuth access tokens, which the instance issues with `jwt()` and `@better-auth/oauth-provider`, as `demoOptions` above does: `OAuth.accessToken({ resource })`, the `bearer` entry, verifies a token was issued for the server, and the provider publishes that `resource` with the instance's issuer for a client's discovery. Selecting `oauth2Authorize` serves the authorization server's metadata.

```ts example=better-auth-notes/src/platform/login.ts
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Schema } from "effect";

import { Login } from "../identity/Identity.js";
import { Auth, serverResource } from "./better-auth.js";

const Claims = Schema.Struct({ sub: Schema.String, email: Schema.String });

export const authenticate = BetterAuth.layer(
  Login,
  Auth,
  (resolved) =>
    resolved.scheme === "bearer"
      ? Schema.decodeUnknownEffect(Claims)(resolved.found).pipe(
          Effect.map(({ sub, email }) => ({ id: sub, email })),
          Effect.mapError(() => new Action.Unauthenticated())
        )
      : Effect.succeed({
          id: resolved.found.user.id,
          email: resolved.found.user.email,
        }),
  {
    lookup: {
      bearer: OAuth.accessToken({
        resource: serverResource,
        scopesSupported: ["notes"],
      }),
    },
  }
);
```

Bind the actions with the served descriptor and provide the provider, as [better-auth-notes/src/routes.ts](../examples/better-auth-notes/src/routes.ts) does for `ActionHttp`, `ActionMcp` and the instance's routes: one descriptor and one provider serve the browser's cookie and an OAuth client's access token on every surface, `protect` included. One provider publishes one `resource`, so the example names the server's origin, with the trailing slash a client sends; `Authentication.ProtectedResource`'s `resource` says which clients that leaves out.

## One database

`BetterAuth.database` shares the application's SQLite or Postgres `SqlClient`. Inside `sql.withTransaction`, call endpoints through `api` and return their result directly. To use the adapter, call `api((_, context) => context.internalAdapter.deleteUserSessions(id))`. The call runs in a savepoint. After hooks wait for the outer commit and are discarded on rollback.

Mount Better Auth’s HTTP routes outside transactions on that client. Better Auth manages its own HTTP hook queue, so the handler rejects a nested request before any writes. A `before` hook written with `BetterAuth.callback` joins Better Auth's transaction.

`Auth.migrate` creates Better Auth's tables at startup, for its options and plugins, and fails with `SchemaDrift` when a table cannot be brought to Better Auth's schema. To review a schema change before it runs, such as a new plugin's or an upgrade's, read `Auth.pending`, the SQL `migrate` would run as an `Option`, and fail startup while it is `Some`, shipping the change as a migration of the application's own. Built on a `SqlClient` of its own, such as a separate file, Better Auth keeps to that database, and joins no transaction of the application's.

```ts example=better-auth-notes/src/server.ts
import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { SqliteClient } from "@effect/sql-sqlite-node";
import * as Stored from "@gjermundgaraba/effect-actions/Stored";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";

import { Auth } from "./platform/better-auth.js";
import { layerNoteStore } from "./platform/notes.js";
import { routes } from "./routes.js";

const demoListen = { host: "127.0.0.1", port: 3000 };

const demoDatabase = SqliteClient.layer({ filename: "better-auth-notes.db" });

HttpRouter.serve(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provide([layerNoteStore, Stored.layerIdempotency]),
  Layer.provide(demoDatabase),
  Layer.provide(NodeHttpServer.layer(createServer, demoListen)),
  Layer.launch,
  NodeRuntime.runMain()
);
```

The notes' store, [better-auth-notes/src/platform/notes.ts](../examples/better-auth-notes/src/platform/notes.ts), runs on the same `SqlClient`, and so does `Stored.layerIdempotency`, which keeps the answers of `createNote`, an action with an `idempotencyKey`. Direct calls on `instance` can stall on the connection held by an open transaction.

## Which credential wins

The first declared scheme with a credential wins. In this example the session cookie comes first, then Bearer, then the API key. A rejected cookie ends the lookup even if the request also carries a valid access token.

The lookup receives the full `cookie` header for a session (including cookies such as `dont_remember`), only `authorization` for Bearer, and no headers for an API key. `BetterAuth.apiKeyGetter` reads the key from the lookup's request object. A `lookup` entry replaces `getSession` only for the scheme it names.

Better Auth's own routes see every header the client sends; an API key is a session to the actions' lookup alone, as `BetterAuth.apiKeyGetter` says.

A session renews through `ActionHttp`, `ActionMcp` and `protect`; over `ActionRpc` no renewed cookie reaches the client.

## Sign in from a browser

A browser signs in with Better Auth's own client, `createAuthClient` from `better-auth/client`, whose `signIn.email` and `signUp.email` resolve `{ data, error }` and set the session cookie; nothing of this package runs there. Wrap a call in `Effect.tryPromise` and turn its `error`, `{ code, message, status }`, into a tagged error of the application's that keeps its `code`, rather than reading Better Auth's responses by hand.

## Sign in with OAuth

An OAuth client, such as an MCP client or a phone app, signs its user in through the instance's authorization server and sends the access token as Bearer, which the provider above verifies. The instance's `loginPage` and `consentPage` are pages the application serves; Better Auth sends the user there while a client signs in.

## Test as a signed-in user

`Testing.signedIn` saves a user and opens a session on any instance, with Better Auth's `testUtils()` helpers and no plugin in its options: give a client its `headers`, the cookie, or its `token` as a Bearer token when the instance uses `bearer()` and the scheme keeps `getSession`. The example uses OAuth for Bearer, so use `Testing.accessToken` there. Better Auth reads the wall clock, not `TestClock`.

```ts example=better-auth-notes/test/routes.test.ts
import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Stored from "@gjermundgaraba/effect-actions/Stored";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { Http } from "../src/Api.js";
import { Auth } from "../src/platform/better-auth.js";
import { layerNoteStore } from "../src/platform/notes.js";
import { routes } from "../src/routes.js";

const served = CoreTesting.layer(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge([layerNoteStore, Stored.layerIdempotency]),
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

  it.effect("serves one user's notes to their session cookie", () =>
    Effect.gen(function* () {
      const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

      const byCookie = yield* ActionHttp.client(Http, {
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.setHeaders(ada.headers)
        ),
      });

      const plan = yield* byCookie.createNote({
        title: "Plan",
        requestId: "plan-1",
      });

      expect(
        yield* byCookie.createNote({ title: "Plan", requestId: "plan-1" })
      ).toStrictEqual(plan);

      expect(
        (yield* byCookie.listNotes()).map(({ title }) => title)
      ).toStrictEqual(["Welcome", "Plan"]);
      expect(yield* byCookie.whoAmI()).toStrictEqual({
        id: ada.user.id,
        email: "ada@example.com",
      });
    }).pipe(Effect.provide(served))
  );
});
```

`Testing.accessToken(Auth, ada, { resource })` gives a signed-in user an access token for an OAuth client, as [better-auth-notes/test/mcp.test.ts](../examples/better-auth-notes/test/mcp.test.ts) does.
