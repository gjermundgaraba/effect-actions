import { oauthProvider } from "@better-auth/oauth-provider";
import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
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
const callback = "http://127.0.0.1:9999/callback";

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
  ])
).pipe(
  Layer.provide(
    BetterAuth.layer(
      Login,
      Auth,
      ({ sub }) => Effect.succeed({ id: sub ?? "", email: "" }),
      { lookup: BetterAuth.accessToken({ resource: notes }) }
    )
  ),
  Layer.provideMerge(Auth.layer)
);

const verifier = "a-code-verifier-of-at-least-43-characters-long";

const tokenFor = (headers: Headers, resource: string) =>
  Effect.gen(function* () {
    const { api } = yield* Auth;

    const client = yield* api(
      async (endpoints) =>
        await endpoints.adminCreateOAuthClient({
          headers,
          body: {
            application_type: "native",
            token_endpoint_auth_method: "none",
            redirect_uris: [callback],
            skip_consent: true,
            scope: "notes",
            resources: [resource],
          },
        })
    );

    const challenge = Buffer.from(
      yield* Effect.promise(
        async () =>
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier)
          )
      )
    ).toString("base64url");

    const authorized = yield* api(
      async (endpoints) =>
        await endpoints.oauth2Authorize({
          headers,
          body: {},
          query: {
            response_type: "code",
            client_id: client.client_id,
            redirect_uri: callback,
            scope: "notes",
            state: "state",
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource,
          },
          asResponse: true,
        })
    );

    const code = new URL(
      authorized.headers.get("location") ?? ""
    ).searchParams.get("code");

    const { access_token } = yield* api(
      async (endpoints) =>
        await endpoints.oauth2Token({
          body: {
            grant_type: "authorization_code",
            code: code ?? "",
            redirect_uri: callback,
            client_id: client.client_id,
            code_verifier: verifier,
            resource,
          },
        })
    );

    return access_token;
  });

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

describe("BetterAuth.accessToken", () => {
  it.effect(
    "resolves a user's access token for the resource to the identity, and refuses one for another resource and a session token",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const forNotes = yield* whoAmI(yield* tokenFor(ada.headers, notes));

        expect(forNotes).toStrictEqual({
          status: 200,
          body: { id: ada.user.id, email: "" },
        });

        expect(
          (yield* whoAmI(yield* tokenFor(ada.headers, other))).status
        ).toBe(401);
        expect((yield* whoAmI(ada.token)).status).toBe(401);
      }).pipe(Effect.provide(served))
  );
});
