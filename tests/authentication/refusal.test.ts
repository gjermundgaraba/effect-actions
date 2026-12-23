import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import { authenticate } from "../support/app/authentication.js";
import { authorize, CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import { post } from "../support/requests.js";
import { serve } from "../support/serve.js";

class Caller extends Context.Service<Caller, string>()("refusal/Caller") {
  static principal(caller: string) {
    return caller;
  }
}

const CallerLogin = Authentication.make("refusal.CallerLogin", Caller);

const Private = Action.make("private", {
  description: "Signed in only",
  readOnly: true,
  caller: Caller,
  success: Schema.String,
});

const answering = Action.implement(Private, () => Caller, {
  authorize: Action.allowAll,
});

const resource = {
  resource: "https://api.example.com/mcp?tenant=alice\\",
  authorizationServers: ["https://auth.example.com"],
  scopesRequired: ["docs:read"],
} satisfies Authentication.ProtectedResource;

const readAsClient = async (response: Response) => ({
  status: response.status,
  body: await response.text(),
  contentType: response.headers.get("content-type"),
  cacheControl: response.headers.get("cache-control"),
  challenge: response.headers.get("www-authenticate"),
});

const answeredByProtectedRoute = async (
  error: Action.Refusal,
  authorization: string | undefined,
  protectedResource: Authentication.ProtectedResource | undefined
) => {
  const request = new Request(
    "https://api.example.com/api/private",
    post("/api/private")
  );

  if (authorization !== undefined) {
    request.headers.set("authorization", authorization);
  }

  return await serve(
    ActionHttp.layer(
      ActionHttp.make([Private], { authentication: CallerLogin }),
      answering
    ).pipe(
      Layer.provide(
        Authentication.layer(
          CallerLogin,
          () => Effect.fail(error),
          protectedResource === undefined ? {} : { protectedResource }
        )
      )
    )
  ).handler(request);
};

const refusedBeforeVerifier = new Action.Unauthenticated({
  message: "A bearer token is required.",
});

const scoped = new Action.Forbidden({
  message: "Requires docs:write.",
  scopes: ["docs:write"],
});

describe("refusal", () => {
  it.for([
    ["a 401 without credentials", refusedBeforeVerifier, undefined],
    [
      "a 401 to a bearer token",
      new Action.Unauthenticated({ message: "Expired." }),
      "Bearer x",
    ],
    ["a 401 to another scheme", refusedBeforeVerifier, "Basic eA=="],
    ["a 403 naming scopes", scoped, "Bearer x"],
    [
      "a 403 whose message is no RFC 6750 description",
      new Action.Forbidden({
        message: 'Needs "write".',
        scopes: ["docs:write"],
      }),
      "Bearer x",
    ],
    [
      "a 403 naming no scopes",
      new Action.Forbidden({ message: "Not yours." }),
      "Bearer x",
    ],
  ] as const)(
    "admits outside the router answering %s as a protected route does, with and without a resource",
    async ([, error, header]) => {
      for (const protectedResource of [undefined, resource]) {
        const outside = await Effect.runPromise(
          Effect.flip(
            Authentication.admit(CallerLogin, {
              headers: header === undefined ? {} : { authorization: header },
            })
          ).pipe(
            Effect.map(HttpServerResponse.toWeb),
            Effect.provide(
              Authentication.layer(
                CallerLogin,
                () => Effect.fail(error),
                protectedResource === undefined ? {} : { protectedResource }
              ).pipe(Layer.provide(HttpRouter.layer))
            )
          )
        );

        await expect(readAsClient(outside)).resolves.toStrictEqual(
          await readAsClient(
            await answeredByProtectedRoute(error, header, protectedResource)
          )
        );
      }
    }
  );
});

describe("an upgrade handler admitting outside the router", () => {
  const Write = Action.make("write", {
    description: "Write",
    readOnly: false,
    caller: CurrentActor,
  });

  const writingAuthorizedAsAdmit = Action.implement(Write, () => Effect.void, {
    authorize,
  });

  const Visitor = Authentication.make("refusal.Visitor", Caller, {
    security: {
      session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }),
      key: HttpApiSecurity.apiKey({ in: "query", key: "key" }),
      bearer: HttpApiSecurity.bearer,
    },
  });

  it.effect("preserves the web request URL for a host-dependent verifier", () =>
    Effect.gen(function* () {
      const request = new Request("https://app.example.com:8443/live?room=1", {
        headers: { authorization: "Bearer t1" },
      });

      expect(yield* Authentication.admit(Visitor, request)).toBe(request.url);
    }).pipe(
      Effect.provide(
        Authentication.layer(Visitor, () =>
          HttpServerRequest.HttpServerRequest.pipe(
            Effect.flatMap(HttpServerRequest.toWeb),
            Effect.orDie,
            Effect.map((request) => request.url)
          )
        )
      )
    )
  );

  it.effect.each([
    [
      "a Node request's cookie",
      { url: "/socket", headers: { cookie: ["theme=dark; session=s1"] } },
      "session:s1",
    ],
    [
      "a Node request's query key",
      { url: "/socket?room=1&key=k1", headers: {} },
      "key:k1",
    ],
    [
      "a web Request's bearer token",
      new Request("https://api.example.com/socket", {
        headers: { authorization: "Bearer t1" },
      }),
      "bearer:t1",
    ],
  ] as const)("admits by %s", ([, request, expected]) =>
    Effect.gen(function* () {
      expect(yield* Authentication.admit(Visitor, request)).toBe(expected);
    }).pipe(
      Effect.provide(
        Authentication.layer(Visitor, ({ scheme, credential }) =>
          Effect.succeed(`${scheme}:${Redacted.value(credential)}`)
        )
      )
    )
  );

  it("answers a refusal its run fails with as the route answers its authorizer's", async () => {
    const request = post("/api/write");
    request.headers.set("authorization", "Bearer reader");

    const outside = await Effect.runPromise(
      Effect.flip(
        Authentication.admit(
          Login,
          { headers: { authorization: "Bearer reader" } },
          authorize(Write)
        )
      ).pipe(
        Effect.map(HttpServerResponse.toWeb),
        Effect.provide(authenticate.pipe(Layer.provide(HttpRouter.layer)))
      )
    );

    const response = await serve(
      ActionHttp.layer(
        ActionHttp.make([Write], { authentication: Login }),
        writingAuthorizedAsAdmit
      ).pipe(Layer.provide(authenticate))
    ).handler(request);

    await expect(readAsClient(outside)).resolves.toStrictEqual(
      await readAsClient(response)
    );
  });
});
