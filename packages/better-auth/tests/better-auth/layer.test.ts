import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Cause, Effect, Exit, Layer } from "effect";
import type { Scope } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
  CurrentUser,
  memoryApp,
  pluggedApp,
  pluggedInstance,
  postgresApp,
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

describe("BetterAuth.layer over a memory instance", () => {
  everyInstance(memoryApp);
});

describe("BetterAuth.layer over an organization(), apiKey() and bearer() instance", () => {
  everyInstance(pluggedApp);

  const { Auth, Http, served } = pluggedApp;

  it.effect("resolves a bearer token and an API key to the identity", () =>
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

      const { key } = yield* Effect.promise(
        async () =>
          await pluggedInstance.api.createApiKey({
            body: { userId: ada.user.id },
          })
      );

      const byKey = yield* sent(
        HttpClientRequest.setHeader(whoAmI, "x-api-key", key)
      );

      expect(byKey.body).toStrictEqual({
        id: ada.user.id,
        email: "ada@example.com",
      });

      const byWrongKey = yield* sent(
        HttpClientRequest.setHeader(whoAmI, "x-api-key", "not-a-key")
      );

      expect(byWrongKey.status).toBe(401);
    }).pipe(Effect.provide(served))
  );
});

describe("BetterAuth.layer over a descriptor of Bearer alone", () => {
  const { Auth } = pluggedApp;

  const Tokens = Authentication.make("test.Tokens", CurrentUser, {
    security: Contract.credentials({ cookie: false, apiKeyHeader: false }),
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
        BetterAuth.layer(Tokens, Auth, ({ user }) =>
          Effect.succeed({ id: user.id, email: user.email })
        )
      )
    )
  ).pipe(Layer.provideMerge(Auth.layer));

  it.effect(
    "refuses a token that resolves no session even beside a signed-in cookie, and accepts the token alone",
    () =>
      Effect.gen(function* () {
        const ada = yield* Testing.signedIn(Auth, { email: "ada@example.com" });

        const forged = yield* sent(
          whoAmI.pipe(
            HttpClientRequest.setHeaders(ada.headers),
            HttpClientRequest.bearerToken("forged.signature")
          )
        );

        expect(forged.status).toBe(401);

        const byToken = yield* sent(
          HttpClientRequest.bearerToken(whoAmI, ada.token)
        );

        expect(byToken.body).toStrictEqual({
          id: ada.user.id,
          email: "ada@example.com",
        });
      }).pipe(Effect.provide(served))
  );
});

it.effect(
  "keeps a sign-in Better Auth was told not to remember a browser-session cookie",
  () =>
    Effect.gen(function* () {
      const { api } = yield* sqliteApp.Auth;

      yield* api.signUpEmail({
        body: {
          email: "ada@example.com",
          password: "a-long-password",
          name: "Ada",
        },
      });

      const { headers } = yield* api.signInEmail({
        body: {
          email: "ada@example.com",
          password: "a-long-password",
          rememberMe: false,
        },
        returnHeaders: true,
      });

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

describe("BetterAuth.layer over BetterAuth.database on Postgres", () => {
  everyInstance(postgresApp);
});

describe("BetterAuth.layer's cookie name", () => {
  it.effect(
    "refuses to build for a descriptor whose cookie Better Auth never sets, which would refuse every browser",
    () =>
      Effect.gen(function* () {
        const { Auth } = memoryApp;

        const Login = Authentication.make("test.Stale", CurrentUser, {
          security: Contract.credentials({ cookie: "session" }),
          principal: (user) => user.id,
        });

        const exit = yield* Layer.build(
          BetterAuth.layer(Login, Auth, ({ user }) =>
            Effect.succeed({ id: user.id, email: user.email })
          ).pipe(Layer.provide(Auth.layer))
        ).pipe(Effect.scoped, Effect.exit);

        expect(
          Cause.squash(Exit.isFailure(exit) ? exit.cause : Cause.empty)
        ).toStrictEqual(
          new Error(
            'Authentication "test.Stale" reads the cookie session, but Better Auth names its session cookie better-auth.session_token: build the server\'s descriptor with Contract.credentials({ cookie: BetterAuth.sessionCookie(auth) })'
          )
        );
      })
  );
});
