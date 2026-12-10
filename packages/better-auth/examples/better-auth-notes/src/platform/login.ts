import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Schema } from "effect";

import { Login } from "../identity/Identity.js";
import { Auth, serverResource } from "./better-auth.js";

const Claims = Schema.Struct({ sub: Schema.String, email: Schema.String });

export const authenticate = BetterAuth.layer(
  Login,
  Auth,
  (resolved) =>
    resolved.scheme === "bearer"
      ? Schema.decodeUnknownEffect(Claims)(resolved.found).pipe(
          Effect.map(({ sub, email }) => ({ id: sub, email })),
          Effect.mapError(() => new Action.Unauthenticated())
        )
      : Effect.succeed({
          id: resolved.found.user.id,
          email: resolved.found.user.email,
        }),
  {
    lookup: {
      bearer: OAuth.accessToken({
        resource: serverResource,
        scopesSupported: ["notes"],
      }),
    },
  }
);
