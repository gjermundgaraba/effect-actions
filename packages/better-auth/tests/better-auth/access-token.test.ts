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
  security: {
    session: HttpApiSecurity.apiKey({
      in: "cookie",
      key: "better-auth.session_token",
    }),
    bearer: HttpApiSecurity.bearer,
  },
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
        (resolved) =>
          Effect.succeed(
            resolved.scheme === "bearer"
              ? { id: resolved.found.sub ?? "", email: "" }
              : { id: resolved.found.user.id, email: resolved.found.user.email }
          ),
        { lookup: { bearer: OAuth.accessToken({ resource: notes }) } }
      )
    )
  )
).pipe(Layer.provideMerge(Auth.layer));

const whoAmI = (
  signIn: (
    request: HttpClientRequest.HttpClientRequest
  ) => HttpClientRequest.HttpClientRequest
) =>
  Effect.flatMap(
    HttpClient.execute(
      signIn(
        HttpClientRequest.post("/api/whoAmI").pipe(
          HttpClientRequest.bodyJsonUnsafe({})
        )
      )
    ),
    (response) =>
      Effect.map(response.json, (body) => ({ status: response.status, body }))
  );

describe("OAuth.accessToken as the Bearer scheme's lookup", () => {
  it.effect(
    "signs one user in by their access token for the resource and by their session cookie, and refuses a token for another resource and a session token as Bearer",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        expect(
          yield* whoAmI(
            HttpClientRequest.bearerToken(
              yield* Testing.accessToken(Auth, ada, { resource: notes })
            )
          )
        ).toStrictEqual({ status: 200, body: { id: ada.user.id, email: "" } });
        expect(
          yield* whoAmI(HttpClientRequest.setHeaders(ada.headers))
        ).toStrictEqual({
          status: 200,
          body: { id: ada.user.id, email: "ada@example.com" },
        });

        expect(
          (yield* whoAmI(
            HttpClientRequest.bearerToken(
              yield* Testing.accessToken(Auth, ada, { resource: other })
            )
          )).status
        ).toBe(401);
        expect(
          (yield* whoAmI(HttpClientRequest.bearerToken(ada.token))).status
        ).toBe(401);
      }).pipe(Effect.provide(served))
  );
});
