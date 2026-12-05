import { Context } from "effect";
import type { Effect } from "effect";

import type { Unavailable } from "./errors.js";

export class Wake extends Context.Service<
  Wake,
  {
    readonly wakeAt: (at: number) => Effect.Effect<void, Unavailable>;
    readonly until: (at: number) => Effect.Effect<void>;
  }
>()("effect-actions/Wake") {}
