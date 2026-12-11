import { Context } from "effect";
import type { Effect } from "effect";

import { slept } from "./wake.js";

export const Host = Context.Reference<{
  readonly storePath: readonly string[];
  readonly waitUntil: (at: number) => Effect.Effect<void>;
  readonly expiry: (at: number) => Effect.Effect<void>;
  readonly runsEmit: boolean;
}>("effect-actions/Host", {
  defaultValue: () => ({
    storePath: ["webhook"],
    waitUntil: slept,
    expiry: slept,
    runsEmit: true,
  }),
});
