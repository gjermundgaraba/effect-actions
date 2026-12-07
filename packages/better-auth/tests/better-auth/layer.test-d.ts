import { expectTypeOf } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import type { Layer } from "effect";
import { Effect } from "effect";
import type { HttpRouter } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";

import { CurrentUser } from "../support/app.js";

class Auth extends BetterAuth.Service<Auth>()(
  "test/Typed",
  betterAuth({ plugins: [organization()] })
) {}

const principal = (user: { readonly id: string }) => user.id;

export const layerTypes = () => {
  BetterAuth.layer(
    Authentication.make("test.Typed", CurrentUser, {
      security: {
        session: HttpApiSecurity.apiKey({
          in: "cookie",
          key: "better-auth.session_token",
        }),
        token: HttpApiSecurity.bearer,
        key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
      },
      principal,
    }),
    Auth,
    ({ session, user }) => {
      expectTypeOf(session.activeOrganizationId).toEqualTypeOf<
        string | null | undefined
      >();

      return Effect.succeed({ id: user.id, email: user.email });
    }
  );
};

export const publishedTypes = () => {
  const Bearer = Authentication.make("test.Bearer", CurrentUser, {
    security: HttpApiSecurity.bearer,
    principal,
  });

  const published = BetterAuth.layer(
    Bearer,
    Auth,
    ({ user }) => Effect.succeed({ id: user.id, email: user.email }),
    {
      protectedResource: Effect.succeed({
        resource: "https://a.example/mcp",
        authorizationServers: ["https://as.example"],
      } as const),
    }
  );

  expectTypeOf<HttpRouter.HttpRouter>().toExtend<
    Layer.Services<typeof published>
  >();
};
