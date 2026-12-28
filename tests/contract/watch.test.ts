import { describe, expect, it } from "@effect/vitest";
import {
  Data,
  DateTime,
  Duration,
  Effect,
  Fiber,
  Logger,
  Predicate,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import { watching } from "../../src/contract/watch.js";
import type { Transport } from "../../src/contract/watch.js";

const Changed = Event.make("user.changed", {
  description: "A user changed.",
  payload: { id: Schema.String },
  caller: Action.Anyone,
});

class Blip extends Data.TaggedError("Blip") {}

const occurrence = (id: string) => ({
  _tag: "Occurrence" as const,
  eventId: id,
  name: Changed.name,
  timestamp: DateTime.makeUnsafe(0),
  data: { id },
  cursor: id,
});

const refused = (value: string) =>
  Event.SubscriptionError.of(
    Changed.name,
    new Event.Unsupported({ feature: "deliveryMode", value })
  );

const recordIn = (history: string[]) => (entry: string) =>
  Effect.sync(() => {
    history.push(entry);
  });

describe("a watch's reconnects", () => {
  it.effect(
    "report neither a clean reopen as a retry nor cancellation during backoff as exhaustion",
    () =>
      Effect.gen(function* () {
        const attempts = [Stream.empty];

        const transport: Transport<Blip, never> = {
          name: Changed.name,
          poll: () => Effect.die("A streamed watch polled"),
          stream: () => attempts.shift() ?? Stream.fail(new Blip()),
          transient: Predicate.isTagged("Blip"),
        };

        const signals: string[] = [];

        const watched = yield* watching(transport, {
          reconnect: Schedule.recurs(1),
          onWatch: recordIn(signals),
        }).pipe(
          Stream.runDrain,
          Effect.provide(Logger.layer([])),
          Effect.forkChild
        );

        yield* TestClock.adjust("1500 millis");
        yield* Fiber.interrupt(watched);

        expect(signals).toStrictEqual(["retry"]);
      })
  );
});

const pushing = (
  refusal: Event.SubscriptionError,
  polledFrom: Array<string | null>
): Transport<Blip | Event.SubscriptionError, never> => ({
  name: Changed.name,
  poll: (cursor) =>
    Effect.sync(() => {
      polledFrom.push(cursor);

      return {
        events: [occurrence("u2")],
        cursor: "u2",
        truncated: false,
        hasMore: false,
        nextPoll: Duration.seconds(5),
      };
    }),
  stream: () =>
    Stream.make(occurrence("u1")).pipe(Stream.concat(Stream.fail(refusal))),
  transient: Predicate.isTagged("Blip"),
});

describe("a watch left to choose its mode", () => {
  it.effect(
    "polls from the position its stream reached once the server refuses to push",
    () =>
      Effect.gen(function* () {
        const polledFrom: Array<string | null> = [];
        const signals: string[] = [];

        const received = yield* watching(pushing(refused("push"), polledFrom), {
          cursor: "u0",
          reconnect: Schedule.recurs(0),
          onWatch: recordIn(signals),
        }).pipe(Stream.take(2), Stream.runCollect);

        expect(
          received.map((item) => (item._tag === "Gap" ? "gap" : item.eventId))
        ).toStrictEqual(["u1", "u2"]);
        expect(polledFrom).toStrictEqual(["u1"]);
        expect(signals).toStrictEqual(["progress", "progress"]);
      })
  );
});
