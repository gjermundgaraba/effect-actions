# BetterAuth

How a Better Auth instance signs in the callers of protected actions. The package takes the instance, never its options, so any setup plugs in unchanged, its plugins included; the application writes one rule, how a session becomes its identity. Each declaration's JSDoc carries its rules and gotchas; this page shows the one way to wire it.

## Declare the credentials

A descriptor's `security` names the credentials the instance accepts as a record of Effect's native schemes: the session cookie, a Bearer token for Better Auth's `bearer()` plugin and an API key in the header its API key plugin reads. Declare only what the instance accepts, as each scheme is a scheme in OpenAPI and a challenge on a 401; `BetterAuth.layer` reads the schemes by kind, so their names are yours. A browser-safe contracts package declaring the descriptor needs only the core package. A lookup that fails for any reason but the credential, such as the database, is the built-in `Action.Unavailable`, a 503, never a 401, and needs no declaring.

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
) {}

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
    principal: (user) => user.id,
  }
);

export const McpLogin = Authentication.make(
  "better-auth-notes.McpLogin",
  CurrentUser,
  {
    security: { bearer: HttpApiSecurity.bearer },
    principal: (user) => user.id,
  }
);

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});
```

The cookie's name is a deployment fact: Better Auth puts `__Secure-` first over HTTPS and honours `advanced.cookiePrefix`. `BetterAuth.layer` reads the cookie under the instance's name, so the client and the server share `Login` as declared. The API key's header is the other way round: Better Auth keeps `apiKeyHeaders` inside its plugin, so the instance reads it from `Login`, as below.

## Serve the instance

`BetterAuth.Service` declares the instance as a service, or an Effect building it. Its `layer` awaits Better Auth's `$context`, so a bad secret or an unreachable database fails at startup; its `routes` serve Better Auth's own endpoints, such as sign-up and sign-in, under its `basePath`. Here the instance runs on `BetterAuth.database`, the application's own `SqlClient`, as "One database" says; any other Better Auth adapter plugs in the same way.

Write Better Auth's hooks and callbacks, such as `databaseHooks`, email senders and plugin callbacks, as Effects: yield `BetterAuth.callback<R>()` in the Effect building the instance, and wrap each with the `run` it gives. A callback runs with the services the instance was built with, `R`, overlaid with the request's when Better Auth calls it during one; `BetterAuth.HookRefusal` answers the caller 403 with its code, as a `before` hook refusing a sign-up, which then saves no user.

```ts example=better-auth-notes/src/platform/better-auth.ts
import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { bearer, jwt } from "better-auth/plugins";
import { Effect } from "effect";

import { Login } from "../identity/Identity.js";
import { NoteStore } from "../notes/store.js";

export const demoUrl = "http://localhost:3000";

export const mcpResource = `${demoUrl}/mcp`;

export const issuer = `${demoUrl}/api/auth`;

export const demoOptions = {
  baseURL: demoUrl,
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  emailAndPassword: { enabled: true },
  plugins: [
    bearer(),
    apiKey({
      apiKeyHeaders: Login.security.key.key,
      enableSessionForAPIKeys: true,
      rateLimit: { timeWindow: 60_000, maxRequests: 120 },
    }),
    jwt(),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["notes"],
      resources: [mcpResource],
      clientRegistrationDefaultResources: [mcpResource],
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

`BetterAuth.layer` is the descriptor's provider: it hands each request to `getSession`, forwards the cookies Better Auth renews to the response, and gives the session to your identity rule, typed from the instance with every plugin's fields.

```ts example=better-auth-notes/src/platform/login.ts
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Login } from "../identity/Identity.js";
import { Auth } from "./better-auth.js";

export const authenticate = BetterAuth.layer(Login, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
```

Bind the actions with the served descriptor and provide the provider, as [better-auth-notes/src/routes.ts](../examples/better-auth-notes/src/routes.ts) does for `ActionHttp`, `ActionMcp` and the instance's routes.

## One database

`BetterAuth.database` is a Better Auth adapter on the application's `SqlClient`, SQLite or Postgres, so Better Auth's tables live beside the application's, in one database. Every call the package makes runs on the caller's context: inside `sql.withTransaction`, a sign-up and the application's own writes commit or roll back together, and a `callback` Better Auth runs inside its own transaction, such as a `before` hook, writes in that transaction, while an `after` hook waits for the caller's transaction to commit, and never runs when it rolls back, as it waits for Better Auth's own. `Auth.migrate` creates Better Auth's tables at startup, for its options and plugins, and fails with `SchemaDrift` when a table cannot be brought to Better Auth's schema. To review a schema change before it runs, such as a new plugin's or an upgrade's, read `Auth.pending`, the SQL `migrate` would run as an `Option`, and fail startup while it is `Some`, shipping the change as a migration of the application's own. Built on a `SqlClient` of its own, such as a separate file, Better Auth keeps to that database, and joins no transaction of the application's.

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

The notes' store, [better-auth-notes/src/platform/notes.ts](../examples/better-auth-notes/src/platform/notes.ts), runs on the same `SqlClient`, and so does `Stored.layerIdempotency`, which keeps the answers of `createNote`, an action with an `idempotencyKey`. Call Better Auth through `api`, not `instance.api`, wherever a transaction may be open: `BetterAuth.database`'s gotchas say what runs outside it.

## Which credential wins

effect-actions decodes the first scheme declared whose credential a request presents, and Better Auth sees the request with only the header carrying the credential the descriptor chose, a cookie scheme's being the whole `cookie` header, so Better Auth's other cookies such as `dont_remember` still reach it: a descriptor of Bearer alone never signs a browser's cookie or an API key in, and a token whose signature fails is refused, never falling back to the cookie sent with it. To resolve something else, give `BetterAuth.layer` a `lookup`, which replaces `getSession`.

A session renews through `ActionHttp`, `ActionMcp` and `protect`; over `ActionRpc` no renewed cookie reaches the client.

## Sign in from a browser

A browser signs in with Better Auth's own client, `createAuthClient` from `better-auth/client`, whose `signIn.email` and `signUp.email` resolve `{ data, error }` and set the session cookie; nothing of this package runs there. Wrap a call in `Effect.tryPromise` and turn its `error`, `{ code, message, status }`, into a tagged error of the application's that keeps its `code`, rather than reading Better Auth's responses by hand.

## Sign in from an MCP client

An MCP client signs its user in through OAuth: the instance issues access tokens with `jwt()` and `@better-auth/oauth-provider`, as `demoOptions` above does, and the MCP endpoint takes a Bearer token alone, `McpLogin`. Its provider's `lookup` is `BetterAuth.accessToken({ resource })`, which verifies the token was issued for the endpoint, so `identity` takes the token's claims; `protectedResource` publishes the same `resource` and the instance's issuer for the client's discovery, and `authorizationServer` serves the issuer's metadata at the root, outside `basePath`, where a client looks for it.

```ts example=better-auth-notes/src/platform/mcp-login.ts
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Layer, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";

import { McpLogin } from "../identity/Identity.js";
import { Auth, issuer, mcpResource } from "./better-auth.js";

const Claims = Schema.Struct({ sub: Schema.String, email: Schema.String });

export const authenticateMcp = BetterAuth.layer(
  McpLogin,
  Auth,
  (claims) =>
    Schema.decodeUnknownEffect(Claims)(claims).pipe(
      Effect.map(({ sub, email }) => ({ id: sub, email })),
      Effect.mapError(() => new Action.Unauthenticated())
    ),
  {
    lookup: BetterAuth.accessToken({ resource: mcpResource }),
    protectedResource: {
      resource: mcpResource,
      authorizationServers: [issuer],
      scopesSupported: ["notes"],
    },
  }
);

export const authorizationServer = Layer.unwrap(
  Auth.useSync(({ instance }) =>
    HttpRouter.add(
      "GET",
      `/.well-known/oauth-authorization-server${new URL(issuer).pathname}`,
      HttpEffect.fromWebHandler(oauthProviderAuthServerMetadata(instance))
    )
  )
);
```

The instance's `loginPage` and `consentPage` are pages the application serves; Better Auth sends the user there while a client signs in.

## Test as a signed-in user

`Testing.signedIn` saves a user and opens a session on any instance, with Better Auth's `testUtils()` helpers and no plugin in its options: give a client its `headers`, the cookie, or its `token` as a Bearer token. Better Auth reads the wall clock, not `TestClock`.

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

  it.effect("serves one user's notes to their cookie and to their token", () =>
    Effect.gen(function* () {
      const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

      const byCookie = yield* ActionHttp.client(Http, {
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.setHeaders(ada.headers)
        ),
      });

      const byToken = yield* ActionHttp.client(Http, {
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.bearerToken(ada.token)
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
        (yield* byToken.listNotes()).map(({ title }) => title)
      ).toStrictEqual(["Welcome", "Plan"]);
      expect(yield* byToken.whoAmI()).toStrictEqual({
        id: ada.user.id,
        email: "ada@example.com",
      });
    }).pipe(Effect.provide(served))
  );
});
```

`Testing.accessToken(Auth, ada, { resource })` gives a signed-in user an access token for an MCP client, as [better-auth-notes/test/mcp.test.ts](../examples/better-auth-notes/test/mcp.test.ts) does.
