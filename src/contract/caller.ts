import { Context, Effect } from "effect";

import type * as Action from "./Action.js";
import type { Codec } from "./codec.js";

/**
 * The caller of a public action, `caller: Action.Anyone`: anyone, signed in or not, and no
 * authorizer runs for it. Registered globally, so two copies of the package agree on it, as they
 * agree on a name.
 */
export const Anyone: unique symbol = Symbol.for(
  "@gjermundgaraba/effect-actions/Anyone"
);

export type Admit = Effect.Effect<void, unknown, unknown>;

export interface Proving {
  readonly identity: { readonly key: string };
}

export type Called = Pick<Action.Any, "name" | "caller">;

/**
 * An identity service with a stable id for each caller. Define `static principal(user: User) { return user.id }`
 * on the service class. Include the tenant when user ids are unique only within a tenant.
 * Callers with the same principal share saved answers, poll subscriptions and webhooks.
 */
export interface Principal<A> {
  readonly principal: (identity: A) => string;
}

export interface Keyed {
  readonly identity: Principal<unknown>;
  readonly schema?: Codec | undefined;
}

export const principalOf = (
  called: Pick<Called, "caller">,
  keyed: Principal<unknown> | undefined
): Effect.Effect<string | undefined, never, unknown> =>
  keyed === undefined || called.caller === Anyone
    ? Effect.undefined
    : Effect.map(Effect.service(called.caller), keyed.principal);

export const assertAuthentication = (
  contracts: readonly Called[],
  authentication: Proving | undefined,
  noun: "action" | "event" = "action"
): void => {
  for (const contract of contracts) {
    if (
      contract.caller !== Anyone &&
      (authentication === undefined ||
        contract.caller.key !== authentication.identity.key)
    ) {
      throw new Error(
        `Protected ${noun} '${contract.name}' requires its matching authentication descriptor (give it the authentication whose identity the ${noun}'s caller names)`
      );
    }
  }
};

export const assertCaller = (caller: Action.Options["caller"]): void => {
  if (caller !== Anyone && !Context.isKey(caller)) {
    throw new Error(
      "Missing caller: declare Action.Anyone or an identity service key"
    );
  }

  if (caller !== Anyone && Context.isReference(caller)) {
    throw new Error(
      "Invalid caller: an identity is a Context.Service, not a Context.Reference"
    );
  }
};
