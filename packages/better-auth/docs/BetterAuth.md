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

export const McpLogin = Authentication.make(
  "better-auth-notes.McpLogin",
  CurrentUser,
  {
    security: Contract.credentials({ cookie: false, apiKeyHeader: false }),
    error: Contract.Unavailable,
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

The cookie's name is a deployment fact: Better Auth puts `__Secure-` first over HTTPS and honours `advanced.cookiePrefix`. A client declares `Login`, with the default name, as its browser sends the cookie on its own; the server builds a descriptor of the same name from `BetterAuth.sessionCookie`, and its bindings from that one, as below.

## Serve the instance

`BetterAuth.Service` declares the instance as a service, or an Effect building it. Its `layer` awaits Better Auth's `$context`, so a bad secret or an unreachable database fails at startup; its `routes()` serve Better Auth's own endpoints, such as sign-up and sign-in, under its `basePath`.

Write Better Auth's hooks and callbacks, such as `databaseHooks`, email senders and plugin callbacks, as Effects: yield `BetterAuth.callback<R>()` in the Effect building the instance, and wrap each with the `run` it gives. A callback runs with the services the instance was built with, `R`, overlaid with the request's when Better Auth calls it during one; `BetterAuth.HookRefusal` answers the caller 403 with its code, as a `before` hook refusing a sign-up, which then saves no user.

```ts example=better-auth-notes/src/identity/auth.ts
import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer, jwt, testUtils } from "better-auth/plugins";
import { Effect } from "effect";

import { NoteStore } from "../notes/store.js";

export const demoUrl = "http://localhost:3000";

export const mcpResource = `${demoUrl}/mcp`;

export const issuer = `${demoUrl}/api/auth`;

export const demoOptions = {
  baseURL: demoUrl,
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  database: memoryAdapter({
    user: [],
    session: [],
    account: [],
    verification: [],
    apikey: [],
    jwks: [],
    oauthClient: [],
    oauthAccessToken: [],
    oauthRefreshToken: [],
    oauthConsent: [],
    oauthResource: [],
    oauthClientResource: [],
  }),
  emailAndPassword: { enabled: true },
  plugins: [
    bearer(),
    apiKey({ enableSessionForAPIKeys: true }),
    jwt(),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["notes"],
      resources: [mcpResource],
      clientRegistrationDefaultResources: [mcpResource],
      customAccessTokenClaims: ({ user }) => ({ email: user?.email }),
    }),
    testUtils(),
  ],
} satisfies BetterAuthOptions;

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  Effect.gen(function* () {
    const run = yield* BetterAuth.callback<NoteStore>();

    return betterAuth({
      ...demoOptions,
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

```ts example=better-auth-notes/src/identity/verifier.ts
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Auth, demoOptions } from "./auth.js";
import { loginFor } from "./Identity.js";

export const ServedLogin = loginFor(
  BetterAuth.sessionCookie({ options: demoOptions })
);

export const authenticate = BetterAuth.layer(ServedLogin, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
```

Bind the actions with the served descriptor and provide the provider, as [better-auth-notes/src/routes.ts](../examples/better-auth-notes/src/routes.ts) does for `ActionHttp`, `ActionMcp` and the instance's routes.

## Which credential wins

effect-actions decodes the first scheme declared whose credential a request presents, and hands Better Auth every header; Better Auth's own precedence then decides. With `bearer()`, a token whose signature fails falls back to the session cookie sent with it, so a request with a good cookie and a forged token succeeds as the cookie's user. To resolve something else, give `BetterAuth.layer` a `lookup`, which replaces `getSession`.

A session renews through `ActionHttp`, `ActionMcp` and `protect`; over `ActionRpc` no renewed cookie reaches the client.

## Sign in from an MCP client

An MCP client signs its user in through OAuth: the instance issues access tokens with `jwt()` and `@better-auth/oauth-provider`, as `demoOptions` above does, and the MCP endpoint takes a Bearer token alone, `McpLogin`. Its provider's `lookup` is `BetterAuth.accessToken({ resource })`, which verifies the token was issued for the endpoint, so `identity` takes the token's claims; `protectedResource` publishes the same `resource` and the instance's issuer for the client's discovery, and `authorizationServer` serves the issuer's metadata at the root, outside `basePath`, where a client looks for it.

```ts example=better-auth-notes/src/identity/mcp.ts
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Layer, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";

import { Auth, issuer, mcpResource } from "./auth.js";
import { McpLogin } from "./Identity.js";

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

`Testing.signedIn` saves a user and opens a session through Better Auth's `testUtils()` plugin, which the instance must run: give a client its `headers`, the cookie, or its `token` as a Bearer token. Better Auth reads the wall clock, not `TestClock`.

```ts example=better-auth-notes/test/routes.test.ts
import { describe, expect, it } from "@effect/vitest";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { Http } from "../src/Api.js";
import { Auth } from "../src/identity/auth.js";
import { NoteStore } from "../src/notes/store.js";
import { routes } from "../src/routes.js";

const served = CoreTesting.layer(routes).pipe(
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge(NoteStore.layerMemory)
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

      yield* byCookie.createNote({ title: "Plan" });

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

To test an MCP client with an access token, have the signed-in user authorize a client through the instance's `api`, as [better-auth-notes/test/mcp.test.ts](../examples/better-auth-notes/test/mcp.test.ts) does.
