import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { Cause, Context, Effect, ErrorReporter, Layer, Option } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
} from "effect/http";

class Seen extends Context.Service<Seen, string[]>()("test/Seen") {}

class Auth extends BetterAuth.Service<Auth>()(
  "test/Hooked",
  Effect.gen(function* () {
    const run = yield* BetterAuth.callback<Seen>();

    return betterAuth({
      baseURL: "http://localhost",
      secret: "a-test-secret-of-at-least-32-characters",
      emailAndPassword: { enabled: true },
      logger: { disabled: true },
      database: memoryAdapter({
        user: [],
        session: [],
        account: [],
        verification: [],
      }),
      databaseHooks: {
        user: {
          create: {
            before: run((user) =>
              Effect.gen(function* () {
                const request = yield* Effect.serviceOption(
                  HttpServerRequest.HttpServerRequest
                );

                (yield* Seen).push(
                  Option.match(request, {
                    onNone: () => "no request",
                    onSome: ({ url }) => url,
                  })
                );

                if (user.email.startsWith("refused")) {
                  return yield* new BetterAuth.HookRefusal({
                    code: "SIGN_UP_CLOSED",
                    message: "Sign-up is closed.",
                  });
                }

                if (user.email.startsWith("broken")) {
                  return yield* Effect.die(new Error("The hook broke"));
                }
              })
            ),
          },
        },
      },
    });
  })
) {}

const reported: Array<Cause.Cause<unknown>> = [];

const served = CoreTesting.layer(
  Layer.unwrap(
    Auth.useSync(({ handler }) =>
      HttpRouter.add("POST", "/api/auth/sign-up/email", handler)
    )
  )
).pipe(
  Layer.provideMerge(Auth.layer),
  Layer.provideMerge(Layer.succeed(Seen, [])),
  Layer.provide(
    ErrorReporter.layer([
      ErrorReporter.make(({ cause }) => {
        reported.push(cause);
      }),
    ])
  )
);

const signUp = (email: string) =>
  Effect.flatMap(
    HttpClient.execute(
      HttpClientRequest.post("/api/auth/sign-up/email").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          email,
          password: "a-long-password",
          name: "Ada",
        })
      )
    ),
    (response) =>
      Effect.map(response.json, (body) => ({ status: response.status, body }))
  );

const userOf = (email: string) =>
  Auth.use(({ api }) =>
    api(
      async (_, context) => await context.internalAdapter.findUserByEmail(email)
    )
  );

describe("BetterAuth.callback", () => {
  it.effect(
    "answers a hook's refusal 403 with its code and saves no user, running the hook with the request's services and the build's",
    () =>
      Effect.gen(function* () {
        const refused = yield* signUp("refused@example.com");

        expect(refused.status).toBe(403);
        expect(refused.body).toMatchObject({
          code: "SIGN_UP_CLOSED",
          message: "Sign-up is closed.",
        });
        expect(yield* userOf("refused@example.com")).toBeNull();

        expect((yield* signUp("ada@example.com")).status).toBe(200);
        expect(yield* userOf("ada@example.com")).not.toBeNull();

        expect(yield* Seen).toStrictEqual([
          "/api/auth/sign-up/email",
          "/api/auth/sign-up/email",
        ]);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "reports a hook's defect, never its refusal, and saves no user",
    () =>
      Effect.gen(function* () {
        reported.length = 0;

        yield* signUp("refused@example.com");
        yield* signUp("broken@example.com");

        expect(yield* userOf("broken@example.com")).toBeNull();
        expect(reported.map(Cause.squash)).toStrictEqual([
          new Error("The hook broke"),
        ]);
      }).pipe(Effect.provide(served))
  );
});
