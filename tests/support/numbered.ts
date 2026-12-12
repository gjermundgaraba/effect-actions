import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type * as Action from "../../src/contract/Action.js";

export class Caller extends Context.Service<Caller, string>()(
  "numbered/Caller"
) {
  static principal(caller: string) {
    return caller;
  }
}

export class Throttled extends Schema.TaggedError<
  Throttled,
  { readonly brand: unique symbol }
>()("Throttled", {}, { httpApiStatus: 429 }) {}

type OwnError<Tag extends string> = Schema.Codec<{ readonly _tag: Tag }>;

interface OwnErrors<I extends number> {
  readonly 3: readonly [
    OwnError<`${I}a`>,
    OwnError<`${I}b`>,
    OwnError<`${I}c`>,
  ];
  readonly 6: readonly [
    OwnError<`${I}a`>,
    OwnError<`${I}b`>,
    OwnError<`${I}c`>,
    OwnError<`${I}d`>,
    OwnError<`${I}e`>,
    OwnError<`${I}f`>,
  ];
}

type Numbered<I extends number, K extends 3 | 6> = Action.Action<
  `action${I}`,
  Action.Any["input"],
  Action.Any["success"],
  ReadonlyArray<OwnErrors<I>[K][number] | typeof Throttled>,
  true,
  typeof Caller
>;

export type Numbering<
  N extends number,
  K extends 3 | 6,
  Done extends readonly Action.Any[] = [],
> = Done["length"] extends N
  ? Done
  : Numbering<N, K, readonly [...Done, Numbered<Done["length"], K>]>;

export type NumberedHandlers<L extends readonly Action.Any[]> = {
  readonly [A in L[number] as A["name"]]: () => Effect.Effect<void>;
};
