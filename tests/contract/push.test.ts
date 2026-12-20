import { describe, expect, it } from "@effect/vitest";
import { DateTime, Deferred, Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { AnyOccurrence, Checked } from "../../src/contract/occurrence.js";
import { pushed } from "../../src/contract/push.js";
import type { Pushed } from "../../src/contract/push.js";

describe("pushed", () => {
  it.effect(
    "sends only delivered positions in heartbeats and never marks an unfinished replay complete",
    () =>
      Effect.gen(function* () {
        const occurrence = AnyOccurrence.make({
          eventId: "c1",
          name: "counter.counted",
          timestamp: DateTime.makeUnsafe(0),
          data: { n: 1 },
          cursor: "1",
        });

        const open = (cursor: string | null) =>
          cursor === "0"
            ? Stream.concat(
                Stream.make(
                  occurrence,
                  Checked.make({ cursor: "1", drained: false })
                ),
                Stream.never
              )
            : Stream.never;

        const delivering = yield* Deferred.make<undefined>();
        const delivered = yield* Deferred.make<undefined>();
        const sent: Pushed[] = [];

        const pushing = yield* pushed(
          open,
          "0",
          (each) =>
            Effect.andThen(
              each._tag === "Occurrence"
                ? Effect.andThen(
                    Deferred.succeed(delivering, undefined),
                    Deferred.await(delivered)
                  )
                : Effect.void,
              Effect.sync(() => sent.push(each))
            ),
          { positions: "heartbeat", synchronize: true }
        ).pipe(Effect.forkChild);

        yield* Deferred.await(delivering);
        yield* TestClock.adjust("30 seconds");

        const whileDelivering = [...sent];

        yield* Deferred.succeed(delivered, undefined);
        yield* TestClock.adjust("30 seconds");
        yield* Fiber.interrupt(pushing);

        const opening = Checked.make({ cursor: "0", drained: false });
        const waiting = Checked.make({ cursor: "0" });

        expect(whileDelivering).toStrictEqual([opening, waiting]);
        expect(sent).toStrictEqual([
          opening,
          waiting,
          occurrence,
          Checked.make({ cursor: "1" }),
        ]);
      })
  );
});
