import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Schema } from "effect";

import { McpLogin } from "../identity/Identity.js";
import { Auth, mcpResource } from "./better-auth.js";

const Claims = Schema.Struct({ sub: Schema.String, email: Schema.String });

export const authenticateMcp = BetterAuth.layer(
  McpLogin,
  Auth,
  (claims) =>
    Schema.decodeUnknownEffect(Claims)(claims).pipe(
      Effect.map(({ sub, email }) => ({ id: sub, email })),
      Effect.mapError(() => new Action.Unauthenticated())
    ),
  {
    lookup: OAuth.accessToken({
      resource: mcpResource,
      scopesSupported: ["notes"],
    }),
  }
);
