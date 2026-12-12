import { Context, Effect, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";

export class Tenant extends Context.Service<Tenant, string>()(
  "tenant/Tenant"
) {}

export class Actor extends Context.Service<Actor, string>()("tenant/Actor") {
  static principal(actor: string) {
    return actor;
  }
}

export const Who = Action.make("who", {
  description: "Name the caller, an identity of the request's tenant",
  readOnly: true,
  caller: Actor,
  success: Schema.String,
});

export const Public = Action.make("public", {
  description: "Answer anyone",
  readOnly: true,
  caller: Action.Anyone,
  success: Schema.String,
});

export const app = Action.implement(
  [Who, Public],
  { who: () => Actor, public: () => Effect.succeed("public") },
  { authorize: Action.allowAll }
);

export const Login = Authentication.make("tenant.Login", Actor);

export const Http = ActionHttp.make([Who, Public], { authentication: Login });

export const authenticate = Authentication.layer(
  Login,
  ({ credential: token }) =>
    Effect.map(Tenant, (tenant) => `${tenant}:${Redacted.value(token)}`)
);

export const resolveTenant = HttpRouter.middleware<{ provides: Tenant }>()(
  (route) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      Effect.provideService(
        route,
        Tenant,
        request.headers["x-tenant"] ?? "default"
      )
    )
);
