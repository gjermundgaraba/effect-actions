import { expectTypeOf } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { Effect } from "effect";

import { CurrentUser } from "../support/app.js";

class Auth extends BetterAuth.Service<Auth>()(
  "test/Typed",
  betterAuth({ plugins: [organization()] })
) {}

const principal = (user: { readonly id: string }) => user.id;

export const layerTypes = () => {
  BetterAuth.layer(
    Authentication.make("test.Typed", CurrentUser, {
      security: Contract.credentials(),
      error: Contract.Unavailable,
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

  BetterAuth.layer(
    // @ts-expect-error -- A lookup failing for any reason but the credential answers Contract.Unavailable.
    Authentication.make("test.Undeclared", CurrentUser, {
      security: Contract.credentials(),
      principal,
    }),
    Auth,
    ({ user }) => Effect.succeed({ id: user.id, email: user.email })
  );
};
