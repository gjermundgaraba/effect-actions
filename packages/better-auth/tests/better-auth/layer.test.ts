import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import type { Scope } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";

import {
  apiKeyHeader,
  CurrentUser,
  dynamicApp,
  pluggedApp,
  secureApp,
  sqliteApp,
  WhoAmI,
} from "../support/app.js";
import type { Tested } from "../support/app.js";

const sent = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(HttpClient.execute(request), (response) =>
    Effect.map(response.json, (body) => ({
      status: response.status,
      body,
      cookies: response.headers["set-cookie"] ?? "",
      challenge: response.headers["www-authenticate"],
    }))
  );

const whoAmI = HttpClientRequest.post("/api/whoAmI").pipe(
  HttpClientRequest.bodyJsonUnsafe({})
);

const everyInstance = <Self, A extends Tested, S, E>({
  Auth,
  served,
  breaking,
}: {
  readonly Auth: BetterAuth.ServiceClass<Self, string, A, unknown, unknown>;
  readonly served: Layer.Layer<Self | HttpClient.HttpClient | S, E>;
  readonly breaking: Effect.Effect<void, never, Scope.Scope | S>;
}) => {
  it.effect(
    "resolves the session cookie to the identity and answers with the renewed cookie",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const answer = yield* sent(
          HttpClientRequest.setHeaders(whoAmI, ada.headers)
        );

        expect(answer.status).toBe(200);
        expect(answer.body).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });
        expect(answer.cookies).toContain(`better-auth.session_token=`);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "refuses no credential with a challenge, and a stranger's cookie",
    () =>
      Effect.gen(function* () {
        const anyone = yield* sent(whoAmI);

        expect(anyone.status).toBe(401);
        expect(anyone.challenge).toContain("Bearer");

        const stranger = yield* sent(
          HttpClientRequest.setHeader(
            whoAmI,
            "cookie",
            "better-auth.session_token=forged.signature"
          )
        );

        expect(stranger.status).toBe(401);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "answers 503, never 401, when Better Auth's database fails during the lookup",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const answer = yield* Effect.scoped(
          Effect.andThen(
            breaking,
            sent(HttpClientRequest.setHeaders(whoAmI, ada.headers))
          )
        );

        expect(answer.status).toBe(503);
        expect(answer.body).toHaveProperty("_tag", "Unavailable");
      }).pipe(Effect.provide(served))
  );
};

describe("BetterAuth.layer over an organization(), apiKey() and bearer() instance", () => {
  everyInstance(pluggedApp);

  const { Auth, Http, served } = pluggedApp;

  it.effect(
    "resolves a bearer token and an API key to the identity, never lets the key call Better Auth's own routes, and answers a rate-limited key 503",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const byToken = yield* ActionHttp.client(Http, {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(ada.token)
          ),
        });

        expect(yield* byToken.whoAmI()).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });

        const { key } = yield* Auth.use(({ api }) =>
          api(
            async (endpoints) =>
              await endpoints.createApiKey({
                body: { userId: ada.user.id, rateLimitMax: 1 },
              })
          )
        );

        const minting = yield* sent(
          HttpClientRequest.post("/api/auth/api-key/create").pipe(
            HttpClientRequest.setHeader(apiKeyHeader, key),
            HttpClientRequest.bodyJsonUnsafe({ name: "minted" })
          )
        );

        expect(minting.status).toBe(401);

        const byKeyRequest = HttpClientRequest.setHeader(
          whoAmI,
          apiKeyHeader,
          key
        );

        const byKey = yield* sent(byKeyRequest);

        expect(byKey.body).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });

        const byLimitedKey = yield* sent(byKeyRequest);

        expect(byLimitedKey.status).toBe(503);
        expect(byLimitedKey.body).toHaveProperty("_tag", "Unavailable");

        const byWrongKey = yield* sent(
          HttpClientRequest.setHeader(whoAmI, apiKeyHeader, "not-a-key")
        );

        expect(byWrongKey.status).toBe(401);
      }).pipe(Effect.provide(served))
  );
});

describe("BetterAuth.layer over a descriptor of Bearer alone", () => {
  const { Auth } = pluggedApp;

  const Tokens = Authentication.make("test.Tokens", CurrentUser, {
    security: { bearer: HttpApiSecurity.bearer },
    principal: (user) => user.id,
  });

  const Http = ActionHttp.make([WhoAmI], { authentication: Tokens });

  const served = CoreTesting.layer(
    ActionHttp.layer(Http, [
      Action.implement(WhoAmI, () => CurrentUser.useSync((user) => user), {
        authorize: Action.allowAll,
      }),
    ]).pipe(
      Layer.provide(
        BetterAuth.layer(Tokens, Auth, ({ found: { user } }) =>
          Effect.succeed({ id: user.id, email: user.email })
        )
      )
    )
  ).pipe(Layer.provideMerge(Auth.layer));

  it.effect(
    "refuses a token that resolves no session even beside a signed-in cookie or a valid API key",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const { key } = yield* Auth.use(({ api }) =>
          api(
            async (endpoints) =>
              await endpoints.createApiKey({ body: { userId: ada.user.id } })
          )
        );

        for (const beside of [ada.headers, { [apiKeyHeader]: key }]) {
          const forged = yield* sent(
            whoAmI.pipe(
              HttpClientRequest.setHeaders(beside),
              HttpClientRequest.bearerToken("forged.signature")
            )
          );

          expect(forged.status).toBe(401);
        }
      }).pipe(Effect.provide(served))
  );
});

describe("BetterAuth.layer over a descriptor reading an API key from the query", () => {
  it("throws when called", () => {
    const Queried = Authentication.make("test.Queried", CurrentUser, {
      security: {
        session: HttpApiSecurity.apiKey({
          in: "cookie",
          key: "better-auth.session_token",
        }),
        key: HttpApiSecurity.apiKey({ in: "query", key: "api_key" }),
      },
      principal: (user) => user.id,
    });

    expect(() =>
      BetterAuth.layer(Queried, pluggedApp.Auth, ({ found: { user } }) =>
        Effect.succeed({ id: user.id, email: user.email })
      )
    ).toThrow('declare the API key scheme "key" in a header');
  });
});

it.effect(
  "keeps a sign-in Better Auth was told not to remember a browser-session cookie",
  () =>
    Effect.gen(function* () {
      const { api } = yield* sqliteApp.Auth;

      yield* api(
        async (endpoints) =>
          await endpoints.signUpEmail({
            body: {
              email: "ada@example.com",
              password: "a-long-password",
              name: "Ada",
            },
          })
      );

      const { headers } = yield* api(
        async (endpoints) =>
          await endpoints.signInEmail({
            body: {
              email: "ada@example.com",
              password: "a-long-password",
              rememberMe: false,
            },
            returnHeaders: true,
          })
      );

      const answer = yield* sent(
        HttpClientRequest.setHeader(
          whoAmI,
          "cookie",
          headers
            .getSetCookie()
            .map((cookie) => cookie.split(";", 1)[0])
            .join("; ")
        )
      );

      expect(answer.status).toBe(200);
      expect(answer.cookies).not.toMatch(/session_token=[^;]*;[^,]*Max-Age/iu);
    }).pipe(Effect.provide(sqliteApp.served))
);

describe("BetterAuth.layer over BetterAuth.database on SQLite", () => {
  everyInstance(sqliteApp);
});

const signsACookieIn = <Self, A extends Tested, E>(
  option: string,
  {
    Auth,
    served,
  }: {
    readonly Auth: BetterAuth.ServiceClass<Self, string, A, unknown, unknown>;
    readonly served: Layer.Layer<Self | HttpClient.HttpClient, E>;
  },
  cookie: string
) => {
  it.effect(`signs a cookie in with ${option}`, () =>
    Effect.gen(function* () {
      const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

      expect(ada.cookies[0]?.name).toBe(cookie);

      const answer = yield* sent(
        HttpClientRequest.setHeaders(whoAmI, ada.headers)
      );

      expect(answer.status).toBe(200);
    }).pipe(Effect.provide(served))
  );
};

describe("BetterAuth.layer over an instance's host-dependent options", () => {
  signsACookieIn(
    "useSecureCookies, under the instance's __Secure- name",
    secureApp,
    "__Secure-better-auth.session_token"
  );
  signsACookieIn(
    "a dynamic baseURL, resolved from the request's host",
    dynamicApp,
    "better-auth.session_token"
  );
});
