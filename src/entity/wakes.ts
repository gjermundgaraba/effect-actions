import {
  Array,
  Context,
  DateTime,
  Effect,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { ClusterSchema, DeliverAt } from "effect/cluster";
import { Rpc } from "effect/rpc";

import type * as Action from "../contract/Action.js";
import type { Unavailable } from "../contract/errors.js";
import { slept } from "../contract/host.js";
import { reported } from "../contract/reported.js";

export class Wake extends Context.Service<
  Wake,
  {
    readonly wakeAt: (at: number) => Effect.Effect<void, Unavailable>;
  }
>()("effect-actions/Wake") {}

export const wakeTag = "effect-actions/wake";

class WakeAt extends Schema.Class<WakeAt, { readonly brand: unique symbol }>(
  "effect-actions/ActionEntity/WakeAt"
)({ at: Schema.Int }) {
  [DeliverAt.symbol]() {
    return DateTime.makeUnsafe(this.at);
  }
}

export const WakeRpc = Rpc.make(wakeTag, { payload: WakeAt }).annotate(
  ClusterSchema.Persisted,
  true
);

export const makeWake = (
  send: (wake: WakeAt) => Effect.Effect<void, Action.Unavailable>
) =>
  Effect.gen(function* () {
    const pendingLock = yield* Semaphore.make(1);
    const pending = new Set<number>();
    const latest = yield* SubscriptionRef.make(-Infinity);

    const stored = (at: number, covers: (sent: number) => boolean) =>
      pendingLock.withPermit(
        Effect.suspend(() =>
          Array.some([...pending], covers)
            ? Effect.void
            : Effect.uninterruptible(
                Effect.tap(send(new WakeAt({ at })), () =>
                  Effect.sync(() => pending.add(at))
                )
              )
        )
      );

    const due = (at: number) =>
      SubscriptionRef.changes(latest).pipe(
        Stream.filter((woken) => woken >= at),
        Stream.runHead,
        Effect.asVoid
      );

    const until = (at: number) =>
      Effect.matchCauseEffect(
        stored(at, (sent) => sent === at),
        {
          onFailure: (cause) => Effect.andThen(reported(cause), slept(at)),
          onSuccess: () => due(at),
        }
      );

    const woke = (at: number) =>
      pendingLock.withPermit(
        Effect.andThen(
          Effect.sync(() => {
            for (const sent of pending) {
              if (sent <= at) {
                pending.delete(sent);
              }
            }
          }),
          SubscriptionRef.update(latest, (woken) => Math.max(woken, at))
        )
      );

    return {
      wake: Wake.of({ wakeAt: (at) => stored(at, (sent) => sent <= at) }),
      until,
      woke,
    };
  });
