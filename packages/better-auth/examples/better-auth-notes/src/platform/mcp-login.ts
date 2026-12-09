import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Layer, Schema } from "effect";
import { HttpEffect, HttpRouter } from "effect/http";

import { McpLogin } from "../identity/Identity.js";
import { Auth, issuer, mcpResource } from "./better-auth.js";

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
    lookup: BetterAuth.accessToken({ resource: mcpResource }),
    protectedResource: {
      resource: mcpResource,
      authorizationServers: [issuer],
      scopesSupported: ["notes"],
    },
  }
);

export const authorizationServer = Layer.unwrap(
  Auth.useSync(({ instance }) =>
    HttpRouter.add(
      "GET",
      `/.well-known/oauth-authorization-server${new URL(issuer).pathname}`,
      HttpEffect.fromWebHandler(oauthProviderAuthServerMetadata(instance))
    )
  )
);
