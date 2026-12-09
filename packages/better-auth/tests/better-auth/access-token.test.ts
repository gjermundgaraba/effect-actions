import { oauthProvider } from "@better-auth/oauth-provider";
import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { jwt } from "better-auth/plugins";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";

import { CurrentUser, WhoAmI } from "../support/app.js";

const notes = "https://notes.example/mcp";
const other = "https://other.example/mcp";

const instance = betterAuth({
  baseURL: "http://localhost",
  secret: "a-test-secret-of-at-least-32-characters",
  logger: { disabled: true },
  database: memoryAdapter(
    Object.fromEntries(
      [
        "user",
        "session",
        "account",
        "verification",
        "jwks",
        "oauthClient",
        "oauthAccessToken",
        "oauthRefreshToken",
        "oauthConsent",
        "oauthResource",
        "oauthClientResource",
      ].map((model) => [model, []])
    )
  ),
  plugins: [
    jwt(),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["notes"],
      resources: [notes, other],
    }),
  ],
});

class Auth extends BetterAuth.Service<Auth>()("test/OAuth", instance) {}

const Login = Authentication.make("test.OAuth", CurrentUser, {
  security: { bearer: HttpApiSecurity.bearer },
  principal: (user) => user.id,
});

const Http = ActionHttp.make([WhoAmI], { authentication: Login });

const served = CoreTesting.layer(
  ActionHttp.layer(Http, [
    Action.implement(WhoAmI, () => CurrentUser.useSync((user) => user), {
      authorize: Action.allowAll,
    }),
  ]).pipe(
    Layer.provide(
      BetterAuth.layer(
        Login,
        Auth,
        ({ sub }) => Effect.succeed({ id: sub ?? "", email: "" }),
        OAuth.accessToken({ resource: notes, scopes: ["notes"] })
      )
    )
  )
).pipe(Layer.provideMerge(Auth.layer));

const whoAmI = (token: string) =>
  Effect.flatMap(
    HttpClient.execute(
      HttpClientRequest.post("/api/whoAmI").pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.bodyJsonUnsafe({})
      )
    ),
    (response) =>
      Effect.map(response.json, (body) => ({ status: response.status, body }))
  );

describe("OAuth.accessToken", () => {
  it.effect(
    "resolves a user's access token for the resource to the identity, refuses one for another resource and a session token, and publishes the resource with the instance's issuer",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const forNotes = yield* whoAmI(
          yield* Testing.accessToken(Auth, ada, { resource: notes })
        );

        expect(forNotes).toStrictEqual({
          status: 200,
          body: { id: ada.user.id, email: "" },
        });

        expect(
          (yield* whoAmI(
            yield* Testing.accessToken(Auth, ada, { resource: other })
          )).status
        ).toBe(401);
        expect((yield* whoAmI(ada.token)).status).toBe(401);

        const discovery = yield* HttpClient.get(
          "/.well-known/oauth-protected-resource/mcp"
        );

        expect(yield* discovery.json).toMatchObject({
          resource: notes,
          authorization_servers: ["http://localhost/api/auth"],
          scopes_supported: ["notes"],
        });
      }).pipe(Effect.provide(served))
  );
});
