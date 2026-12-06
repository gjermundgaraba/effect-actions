import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { Cause, Effect, Exit, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { CurrentUser, failing, memoryApp, pluggedApp } from "../support/app.js";
import type { Tested, app } from "../support/app.js";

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

const everyInstance = <A extends Tested>({
  Auth,
  routes,
}: ReturnType<typeof app<A>>) => {
  const served = CoreTesting.layer(routes).pipe(Layer.provideMerge(Auth.layer));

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

        failing.database = true;

        const answer = yield* sent(
          HttpClientRequest.setHeaders(whoAmI, ada.headers)
        ).pipe(Effect.ensuring(Effect.sync(() => (failing.database = false))));

        expect(answer.status).toBe(503);
        expect(answer.body).toHaveProperty("_tag", "BetterAuthUnavailable");
      }).pipe(Effect.provide(served))
  );

  it.effect("serves Better Auth's own routes under its basePath", () =>
    Effect.gen(function* () {
      const signUp = yield* sent(
        HttpClientRequest.post("/api/auth/sign-up/email").pipe(
          HttpClientRequest.bodyJsonUnsafe({
            email: "grace@example.com",
            password: "a-long-password",
            name: "Grace",
          })
        )
      );

      expect(signUp.status).toBe(200);

      const answer = yield* sent(
        HttpClientRequest.setHeader(
          whoAmI,
          "cookie",
          signUp.cookies.split(";")[0] ?? ""
        )
      );

      expect(answer.body).toHaveProperty("email", "grace@example.com");
    }).pipe(Effect.provide(served))
  );
};

describe("BetterAuth.layer over a memory instance", () => {
  everyInstance(memoryApp);
});

describe("BetterAuth.layer over an organization(), apiKey() and bearer() instance", () => {
  everyInstance(pluggedApp);

  const { Auth, Http, routes, instance } = pluggedApp;
  const served = CoreTesting.layer(routes).pipe(Layer.provideMerge(Auth.layer));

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
          await instance.api.createApiKey({ body: { userId: ada.user.id } })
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

describe("BetterAuth.layer's cookie name", () => {
  it.effect(
    "refuses to build for a descriptor whose cookie Better Auth never sets, which would refuse every browser",
    () =>
      Effect.gen(function* () {
        const { Auth } = memoryApp;

        const Login = Authentication.make("test.Stale", CurrentUser, {
          security: Contract.credentials({ cookie: "session" }),
          error: Contract.Unavailable,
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
