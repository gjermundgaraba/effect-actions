import { Effect, Predicate } from "effect";

import { Anyone } from "./caller.js";
import type { Contract, ErasedAuthorize } from "./implementation.js";
import { memoized } from "./memo.js";

export type Deferred<T> = [T][T extends unknown ? 0 : never];

export type ErasedAuthorizer =
  | ErasedAuthorize
  | Effect.Effect<ErasedAuthorize, unknown, unknown>;

const checked = (rule: ErasedAuthorize): ErasedAuthorize => {
  if (!Predicate.isFunction(rule)) {
    throw new Error(
      `Missing authorize: not a function (pass your rule, Action.allowAll, or an Effect returning one)`
    );
  }

  return rule;
};

export const authorizerOf = (
  singular: "action" | "event",
  listed: readonly Contract[],
  authorize: ErasedAuthorizer | undefined
) => {
  const holdsProtected = listed.some(({ caller }) => caller !== Anyone);

  if (holdsProtected && authorize === undefined) {
    throw new Error(
      `Protected ${singular}s require authorize, or Action.allowAll`
    );
  }

  if (!holdsProtected && authorize !== undefined) {
    throw new Error(
      `A public-only target takes no authorize (remove it, or list a protected ${singular})`
    );
  }

  const given: ErasedAuthorizer = authorize ?? (() => Effect.void);

  return memoized(
    Effect.isEffect(given)
      ? Effect.map(given, checked)
      : Effect.succeed(checked(given))
  );
};
