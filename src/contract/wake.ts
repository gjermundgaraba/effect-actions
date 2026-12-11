import { Clock, Context, Duration, Effect } from "effect";

import type { Unavailable } from "./errors.js";

export class Wake extends Context.Service<
  Wake,
  {
    readonly wakeAt: (at: number) => Effect.Effect<void, Unavailable>;
  }
>()("effect-actions/Wake") {}

export const slept = (at: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sleep(Duration.millis(Math.max(at - now, 0)))
  );
