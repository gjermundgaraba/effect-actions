import { expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { Cause, Effect, Exit, Layer } from "effect";
import { HttpBody, HttpClient } from "effect/http";

class Auth extends BetterAuth.Service<Auth>()(
  "test/Auth",
  betterAuth({
    baseURL: "http://localhost/account",
    logger: { disabled: true },
    secret: "a-test-secret-of-at-least-32-characters",
    plugins: [
      {
        id: "example",
        endpoints: {
          serverOnly: createAuthEndpoint(
            "/callback/internal",
            { method: "GET", metadata: { SERVER_ONLY: true } },
            async () => null
          ),
          callback: createAuthEndpoint(
            "/:action/private/confirm",
            { method: "GET" },
            async () => null
          ),
          privateCallback: createAuthEndpoint(
            "/reset-password/:token/confirm/:detail?",
            { method: "GET" },
            async () => null
          ),
        },
      },
    ],
  })
) {}

const served = CoreTesting.layer(Auth.routesFor({ callbackOAuth: true })).pipe(
  Layer.provide(Auth.layer)
);

it.effect(
  "mounts both callback methods at the resolved path and leaves unselected endpoints out",
  () =>
    Effect.gen(function* () {
      const url = "/account/callback/example";

      const submitted = yield* HttpClient.post(url, {
        body: HttpBody.jsonUnsafe({ code: "sample" }),
      });

      expect(submitted.headers["location"]).toBe(
        "http://localhost/account/callback/example?code=sample"
      );

      const redirected = yield* HttpClient.get(url);

      expect(redirected.headers["location"]).toContain("/account/error?");
      expect((yield* HttpClient.get("/account/ok")).status).toBe(404);
    }).pipe(Effect.provide(served))
);

it.effect(
  "refuses a callback pattern that would serve an unselected plugin endpoint",
  () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Layer.build(
          CoreTesting.layer(Auth.routesFor({ callback: true })).pipe(
            Layer.provide(Auth.layer)
          )
        )
      );

      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
        "privateCallback"
      );
    })
);
