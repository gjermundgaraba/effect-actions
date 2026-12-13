import { expectTypeOf } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { betterAuth } from "better-auth";
import type { JWTPayload } from "better-auth";
import { organization } from "better-auth/plugins";
import type { Layer } from "effect";
import { Effect } from "effect";
import type { HttpRouter, HttpServerRequest } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";

import { CurrentUser } from "../support/app.js";

class Auth extends BetterAuth.Service<Auth>()(
  "test/Typed",
  betterAuth({ plugins: [organization()] })
) {}

expectTypeOf<
  Effect.Services<typeof Auth.Service.handler>
>().toEqualTypeOf<HttpServerRequest.HttpServerRequest>();

export const layerTypes = () => {
  Auth.routesFor({ callbackOAuth: true, createOrganization: true });
  // @ts-expect-error This instance has no OAuth provider plugin.
  Auth.routesFor({ oauth2Token: true });

  BetterAuth.layer(
    Authentication.make("test.Typed", CurrentUser, {
      security: { bearer: HttpApiSecurity.bearer },
    }),
    Auth,
    ({ found: { session, user } }) => {
      expectTypeOf(session.activeOrganizationId).toEqualTypeOf<
        string | null | undefined
      >();

      return Effect.succeed({ id: user.id, email: user.email });
    }
  );
};

export const publishedTypes = () => {
  const Bearer = Authentication.make("test.Bearer", CurrentUser, {
    security: { bearer: HttpApiSecurity.bearer },
  });

  const published = BetterAuth.layer(
    Bearer,
    Auth,
    ({ found: { user } }) => Effect.succeed({ id: user.id, email: user.email }),
    {
      protectedResource: {
        resource: "https://a.example/mcp",
        authorizationServers: ["https://as.example"],
      },
    }
  );

  expectTypeOf<HttpRouter.HttpRouter>().toExtend<
    Layer.Services<typeof published>
  >();
};

export const lookupTypes = () => {
  const Both = Authentication.make("test.Both", CurrentUser, {
    security: {
      session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }),
      bearer: HttpApiSecurity.bearer,
      key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
    },
  });

  BetterAuth.layer(
    Both,
    Auth,
    (resolved) => {
      if (resolved.scheme === "bearer") {
        expectTypeOf(resolved.found).toEqualTypeOf<JWTPayload>();

        return Effect.succeed({ id: resolved.found.sub ?? "", email: "" });
      }

      if (resolved.scheme === "key") {
        expectTypeOf(resolved.found).toEqualTypeOf<{ id: string }>();

        return Effect.succeed({ id: resolved.found.id, email: "" });
      }

      expectTypeOf(resolved.found.session.activeOrganizationId).toEqualTypeOf<
        string | null | undefined
      >();

      return Effect.succeed({
        id: resolved.found.user.id,
        email: resolved.found.user.email,
      });
    },
    {
      lookup: {
        bearer: OAuth.accessToken({ resource: "https://a.example/" }),
        key: () =>
          Effect.succeed({
            resolve: async () => ({ response: { id: "service" } }),
          }),
      },
    }
  );

  BetterAuth.layer(
    Both,
    Auth,
    ({ scheme }) => Effect.succeed({ id: scheme, email: "" }),
    // @ts-expect-error -- A lookup names one of the descriptor's schemes.
    {
      lookup: {
        bearer: OAuth.accessToken({ resource: "https://a.example/" }),
        token: OAuth.accessToken({ resource: "https://a.example/" }),
      },
    }
  );
};

interface Custom {
  readonly identifier: string;
}

interface Lookup {
  readonly bearer: () => Effect.Effect<BetterAuth.Resolver<Custom>>;
}

export const optionalLookupTypes = (
  lookup: Partial<Lookup>,
  options: BetterAuth.LayerOptions<Lookup>,
  maybeOptions: { readonly lookup: Lookup } | undefined
) => {
  const login = Authentication.make("test.Optional", CurrentUser);

  type Found = Custom | BetterAuth.SessionOf<typeof Auth.Service.instance>;

  const identity = (found: Found) =>
    Effect.succeed(
      "identifier" in found ? { id: found.identifier, email: "" } : found.user
    );

  BetterAuth.layer(
    login,
    Auth,
    ({ found }) => {
      expectTypeOf(found).toEqualTypeOf<Found>();

      return identity(found);
    },
    { lookup }
  );

  BetterAuth.layer(
    login,
    Auth,
    ({ found }) => {
      expectTypeOf(found).toEqualTypeOf<Found>();

      return identity(found);
    },
    options
  );

  BetterAuth.layer(
    login,
    Auth,
    ({ found }) => {
      expectTypeOf(found).toEqualTypeOf<Found>();

      return identity(found);
    },
    maybeOptions
  );
};
