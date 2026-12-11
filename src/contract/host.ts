import { Context } from "effect";
import type { Effect } from "effect";

import { slept } from "./wake.js";

export const Host = Context.Reference<{
  readonly webhooks: {
    readonly storePath: readonly string[];
    readonly waitUntil: (at: number) => Effect.Effect<void>;
    readonly expiry: (at: number) => Effect.Effect<void>;
  };
  readonly emitRefused: string | undefined;
}>("effect-actions/Host", {
  defaultValue: () => ({
    webhooks: { storePath: ["webhook"], waitUntil: slept, expiry: slept },
    emitRefused: undefined,
  }),
});
