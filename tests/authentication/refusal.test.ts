import { describe, expect, it } from "@effect/vitest";
import { Cause, Context, Effect, Exit, Layer, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";

import * as Authentication from "../../src/authentication/Authentication.js";
import {
  answerStepUp,
  recordStepUp,
} from "../../src/authentication/refusal.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import { authenticate } from "../support/app/authentication.js";
import { authorize, CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import { post } from "../support/requests.js";
import { serve } from "../support/serve.js";

class Caller extends Context.Service<Caller, string>()("refusal/Caller") {}

const CallerLogin = Authentication.make("refusal.CallerLogin", Caller, {
  principal: (caller) => caller,
});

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

const metadata =
  "https://api.example.com/.well-known/oauth-protected-resource/mcp?tenant=alice\\\\";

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

  it("answers a 401 with its JSON, no-store and the resource's challenge, its metadata URL escaped", async () => {
    const anonymous = Authentication.refusalResponse(
      new Action.Unauthenticated(),
      {
        protectedResource: resource,
      }
    );

    await expect(
      readAsClient(HttpServerResponse.toWeb(anonymous))
    ).resolves.toStrictEqual({
      status: 401,
      body: '{"_tag":"Unauthenticated","message":"Authentication is required."}',
      contentType: "application/json",
      cacheControl: "no-store",
      challenge: `Bearer scope="docs:read", resource_metadata="${metadata}"`,
    });
  });

  it("refuses a resource with a fragment, a bare `#` included, which its discovery would never answer, as Authentication.layer does", () => {
    const fragment = {
      ...resource,
      resource: `${resource.resource}#tools`,
    } satisfies Authentication.ProtectedResource;

    const message = `A protected resource has no fragment: ${fragment.resource}; drop the "#", which no request URL carries, so its discovery would never answer`;

    expect(() =>
      Authentication.refusalResponse(new Action.Unauthenticated(), {
        protectedResource: fragment,
      })
    ).toThrow(message);
    expect(() =>
      Authentication.layer(CallerLogin, () => Effect.succeed("alice"), {
        protectedResource: fragment,
      })
    ).toThrow(message);

    const bareHashResource = { ...resource, resource: `${resource.resource}#` };
    expect(() =>
      Authentication.refusalResponse(new Action.Unauthenticated(), {
        protectedResource: bareHashResource,
      })
    ).toThrow(
      `A protected resource has no fragment: ${bareHashResource.resource}; drop the "#", which no request URL carries, so its discovery would never answer`
    );
  });

  it("refuses a relative resource, which names no public URL, as Authentication.layer does", () => {
    const relative = {
      ...resource,
      resource: "/mcp",
    } satisfies Authentication.ProtectedResource;

    const message = `A protected resource is an absolute URL: "/mcp" is not one; give the public URL of the endpoint clients connect to, such as https://api.example.com/mcp, read from configuration`;

    expect(() =>
      Authentication.refusalResponse(new Action.Unauthenticated(), {
        protectedResource: relative,
      })
    ).toThrow(message);
    expect(() =>
      Authentication.layer(CallerLogin, () => Effect.succeed("alice"), {
        protectedResource: relative,
      })
    ).toThrow(message);
  });
});

describe("a step-up refusal answering its request", () => {
  const stepUp = recordStepUp(
    Effect.fail(new Action.Forbidden({ scopes: ["write"] }))
  );

  it.effect(
    "answers an MCP request however it ended, its tool's failure being a result",
    () =>
      Effect.gen(function* () {
        const answered = yield* answerStepUp(
          Effect.orElseSucceed(stepUp, () => HttpServerResponse.empty()),
          undefined
        );

        expect(answered.status).toBe(403);
        expect((yield* answerStepUp(stepUp, undefined)).status).toBe(403);
      })
  );

  it.effect(
    "keeps a defect or an interruption after the refusal as the request's own",
    () =>
      Effect.gen(function* () {
        const broken = yield* Effect.exit(
          answerStepUp(
            Effect.ensuring(stepUp, Effect.die("finalizer")),
            undefined
          )
        );

        const interrupted = yield* Effect.exit(
          answerStepUp(Effect.ensuring(stepUp, Effect.interrupt), undefined)
        );

        expect(Exit.isFailure(broken) && Cause.hasDies(broken.cause)).toBe(
          true
        );
        expect(
          Exit.isFailure(interrupted) && Cause.hasInterrupts(interrupted.cause)
        ).toBe(true);
      })
  );
});

describe("the Refusal and BuiltIn schemas", () => {
  class Throttled extends Schema.TaggedError<
    Throttled,
    { readonly brand: unique symbol }
  >()("Throttled", {}) {}

  it("tell a refusal and a built-in failure apart from an error of the application's", () => {
    const errors = [
      new Action.Unauthenticated(),
      new Action.Forbidden(),
      new Action.InvalidInput(),
      new Throttled(),
    ];

    expect(errors.map(Schema.is(Action.Refusal))).toStrictEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(errors.map(Schema.is(Action.BuiltIn))).toStrictEqual([
      true,
      true,
      true,
      false,
    ]);
  });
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
    principal: (caller) => caller,
  });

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
