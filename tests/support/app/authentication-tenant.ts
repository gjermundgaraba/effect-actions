import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Context, Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";

import { actors, CurrentActor } from "./authorization.js";
import type { Actor } from "./authorization.js";
import { Http, Login } from "./binding.js";
import { userActions } from "./handlers.js";

class Tenant extends Context.Service<Tenant, string>()("example/Tenant") {}

const resolveTenant = HttpRouter.middleware<{ provides: Tenant }>()((route) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    Effect.provideService(
      route,
      Tenant,
      request.headers["host"]?.split(".")[0] ?? ""
    )
  )
);

class LogCaller extends HttpApiMiddleware.Service<
  LogCaller,
  { requires: CurrentActor }
>()("example/LogCaller") {}

const LogCallerLive = Layer.succeed(LogCaller, (route) =>
  Effect.flatMap(CurrentActor, ({ id }) =>
    Effect.map(route, HttpServerResponse.setHeader("x-actor", id))
  )
);

class Verifier extends Context.Service<
  Verifier,
  {
    readonly verify: (
      token: Redacted.Redacted
    ) => Effect.Effect<Actor, Action.Unauthenticated>;
  }
>()("example/Verifier") {
  static readonly layer = Layer.sync(Verifier, () => {
    const known = new Map<string, Actor>(Object.entries(actors));

    return Verifier.of({
      verify: (token) =>
        Effect.fromNullishOr(known.get(Redacted.value(token))).pipe(
          Effect.mapError(
            () => new Action.Unauthenticated({ message: "Unknown demo token." })
          )
        ),
    });
  });
}

const authenticate = Authentication.layer(
  Login,
  Effect.gen(function* () {
    const verifier = yield* Verifier;

    return {
      verify: ({
        credential: token,
      }: {
        readonly credential: Redacted.Redacted;
      }) =>
        Effect.gen(function* () {
          const actor = yield* verifier.verify(token);

          if (actor.tenantId !== (yield* Tenant)) {
            return yield* new Action.Forbidden({
              message: "Not a member of this tenant.",
            });
          }

          return actor;
        }),
    };
  })
);

export const routes = ActionHttp.layer(Http, userActions, {
  middleware: [LogCaller],
}).pipe(
  Layer.provide([authenticate, LogCallerLive]),
  Layer.provide(Verifier.layer),
  Layer.provide(resolveTenant.layer)
);
