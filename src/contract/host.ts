import { Clock, Context, Duration, Effect } from "effect";

export const slept = (at: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sleep(Duration.millis(Math.max(at - now, 0)))
  );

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
