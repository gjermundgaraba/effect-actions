import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";

import * as ActionHttp from "../../src/http/ActionHttp.js";
import { post } from "../support/requests.js";
import { serve } from "../support/serve.js";
import {
  Actor,
  app,
  authenticate,
  Http,
  Login,
  Public,
  resolveTenant,
  Who,
} from "../support/tenant.js";

class LogCallerOrAnonymous extends HttpApiMiddleware.Service<LogCallerOrAnonymous>()(
  "layer-middleware/LogCaller"
) {}

const logCaller = (seen: string[]) =>
  Layer.succeed(LogCallerOrAnonymous, (route) =>
    Effect.flatMap(Effect.serviceOption(Actor), (actor) => {
      const caller = Option.getOrElse(actor, () => "anonymous");
      seen.push(caller);

      return Effect.map(
        route,
        HttpServerResponse.setHeader("x-caller", caller)
      );
    })
  );

const signedIn = (body: string) =>
  new Request("http://localhost/api/who", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer alice",
      "x-tenant": "acme",
    },
    body,
  });

const signedInWithoutTenant = (body: string) =>
  new Request("http://localhost/api/who", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer alice",
    },
    body,
  });

describe("an HTTP layer's middleware", () => {
  it("runs a layer's middleware inside the authentication and outside decoding, never for a refusal", async () => {
    const seen: string[] = [];

    const web = serve(
      ActionHttp.layer(Http, app, { middleware: [LogCallerOrAnonymous] }).pipe(
        Layer.provide([authenticate, logCaller(seen)]),
        Layer.provide(resolveTenant.layer)
      )
    );

    const ok = await web.handler(signedIn("{}"));

    expect([
      ok.status,
      ok.headers.get("x-caller"),
      await ok.json(),
    ]).toStrictEqual([200, "acme:alice", "acme:alice"]);

    const malformedBodyPastMiddleware = await web.handler(signedIn("{"));

    expect([
      malformedBodyPastMiddleware.status,
      malformedBodyPastMiddleware.headers.get("x-caller"),
    ]).toStrictEqual([400, null]);
    expect(seen).toStrictEqual(["acme:alice", "acme:alice"]);

    const refused = await web.handler(post("/api/who"));

    expect([refused.status, refused.headers.get("x-caller")]).toStrictEqual([
      401,
      null,
    ]);

    const publicRouteWithoutIdentity = await web.handler(post("/api/public"));

    expect([
      publicRouteWithoutIdentity.status,
      publicRouteWithoutIdentity.headers.get("x-caller"),
    ]).toStrictEqual([200, "anonymous"]);

    expect(seen).toStrictEqual(["acme:alice", "acme:alice", "anonymous"]);
  });

  class Region extends Context.Service<Region, string>()(
    "layer-middleware/Region"
  ) {}

  class NeedsRegion extends HttpApiMiddleware.Service<
    NeedsRegion,
    { requires: Region }
  >()("layer-middleware/NeedsRegion") {}

  class GivesRegion extends HttpApiMiddleware.Service<
    GivesRegion,
    { provides: Region }
  >()("layer-middleware/GivesRegion") {}

  it("feeds what an outer middleware provides to an inner one, the first listed innermost", async () => {
    const order: string[] = [];

    const web = serve(
      ActionHttp.layer(ActionHttp.make([Public]), app, {
        middleware: [NeedsRegion, GivesRegion],
      }).pipe(
        Layer.provide([
          Layer.succeed(GivesRegion, (route) =>
            Effect.sync(() => order.push("gives")).pipe(
              Effect.andThen(Effect.provideService(route, Region, "eu"))
            )
          ),
          Layer.succeed(NeedsRegion, (route) =>
            Effect.flatMap(Region, (region) =>
              Effect.sync(() => order.push("needs")).pipe(
                Effect.andThen(
                  Effect.map(
                    route,
                    HttpServerResponse.setHeader("x-region", region)
                  )
                )
              )
            )
          ),
        ])
      )
    );

    const response = await web.handler(post("/api/public"));

    expect([response.status, response.headers.get("x-region")]).toStrictEqual([
      200,
      "eu",
    ]);
    expect(order).toStrictEqual(["gives", "needs"]);
  });

  class Throttled extends Schema.TaggedError<
    Throttled,
    { readonly brand: unique symbol }
  >()("Throttled", {}, { httpApiStatus: 429 }) {}

  class CallerQuotaBeforeDecoding extends HttpApiMiddleware.Service<
    CallerQuotaBeforeDecoding,
    { requires: Actor }
  >()("layer-middleware/Quota", { error: Throttled }) {}

  it("answers a binding's error a layer middleware fails with, before decoding, as every client decodes it", async () => {
    const counted: string[] = [];

    const Limited = ActionHttp.make([Who], {
      authentication: Login,
      error: [Throttled],
    });

    const web = serve(
      ActionHttp.layer(Limited, app, {
        middleware: [CallerQuotaBeforeDecoding],
      }).pipe(
        Layer.provide([
          authenticate,
          Layer.succeed(CallerQuotaBeforeDecoding, (route) =>
            Effect.flatMap(Actor, (actor) => {
              counted.push(actor);

              return counted.length > 1
                ? Effect.fail(new Throttled())
                : Effect.void;
            }).pipe(Effect.andThen(route))
          ),
        ]),
        Layer.provide(resolveTenant.layer)
      )
    );

    const malformed = await web.handler(signedInWithoutTenant("{"));

    expect(malformed.status).toBe(400);

    const throttled = await web.handler(signedInWithoutTenant("{}"));

    expect(throttled.status).toBe(429);
    expect(
      Schema.decodeUnknownSync(Throttled)(await throttled.json())
    ).toBeInstanceOf(Throttled);
    expect(counted).toStrictEqual(["default:alice", "default:alice"]);
  });
});
