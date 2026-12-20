import { describe, expect, it } from "@effect/vitest";
import {
  Clock,
  Data,
  DateTime,
  Duration,
  Effect,
  Exit,
  Fiber,
  Logger,
  Option,
  Predicate,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import { Checked } from "../../src/contract/occurrence.js";
import { Failed, readOn } from "../../src/contract/push.js";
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
    "wait a second after a failure that follows an occurrence, however many failed before it, then double",
    () =>
      Effect.gen(function* () {
        const opened: number[] = [];

        const transport: Transport<Blip, never> = {
          name: Changed.name,
          poll: () => Effect.die("A streamed watch polled"),
          stream: () =>
            Stream.unwrap(
              Effect.map(Clock.currentTimeMillis, (now) => {
                opened.push(now);

                if (opened.length === 3 || opened.length === 5) {
                  return Stream.make(occurrence("u1")).pipe(
                    Stream.concat(Stream.fail(new Blip()))
                  );
                }

                return opened.length < 6
                  ? Stream.fail(new Blip())
                  : Stream.make(occurrence("u2"));
              })
            ),
          transient: Predicate.isTagged("Blip"),
        };

        const logged: unknown[] = [];
        const signals: string[] = [];

        const watched = yield* watching(transport, {
          mode: "stream",
          onWatch: recordIn(signals),
        }).pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.provide(
            Logger.layer([
              Logger.make(({ message }) => {
                logged.push(Array.isArray(message) ? message[0] : message);
              }),
            ])
          ),
          Effect.forkChild
        );

        yield* TestClock.adjust("20 seconds");

        const received = yield* Fiber.join(watched);

        expect(
          received.map((item) => (item._tag === "Gap" ? "gap" : item.eventId))
        ).toStrictEqual(["u1", "u2"]);
        expect(opened).toStrictEqual([0, 1000, 3000, 4000, 6000, 7000]);
        expect(signals).toStrictEqual([
          "retry",
          "retry",
          "progress",
          "retry",
          "retry",
          "retry",
          "progress",
        ]);
        expect(logged).toStrictEqual(
          ["1s", "2s", "1s", "2s", "1s"].map(
            (wait) => `A watch reconnects in ${wait} after a failure`
          )
        );
      })
  );

  it.effect("wait at most 30 seconds, however many failures in a row", () =>
    Effect.gen(function* () {
      const opened: number[] = [];

      const transport: Transport<Blip, never> = {
        name: Changed.name,
        poll: () => Effect.die("A streamed watch polled"),
        stream: () =>
          Stream.unwrap(
            Effect.map(Clock.currentTimeMillis, (now) => {
              opened.push(now);

              return opened.length < 8
                ? Stream.fail(new Blip())
                : Stream.make(occurrence("u1"));
            })
          ),
        transient: Predicate.isTagged("Blip"),
      };

      const watched = yield* watching(transport, { mode: "stream" }).pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.provide(Logger.layer([])),
        Effect.forkChild
      );

      yield* TestClock.adjust("2 minutes");
      yield* Fiber.interrupt(watched);

      const waits = opened
        .slice(1)
        .map((at, index) => at - (opened[index] ?? 0));

      expect(waits).toStrictEqual([
        1000, 2000, 4000, 8000, 16_000, 30_000, 30_000,
      ]);
    })
  );

  it.effect(
    "stop once their reconnect schedule ends, counting failures in a row from the last occurrence, and fail with the last failure",
    () =>
      Effect.gen(function* () {
        const opened: number[] = [];

        const transport: Transport<Blip | Event.SubscriptionError, never> = {
          name: Changed.name,
          poll: () => Effect.die("A streamed watch polled"),
          stream: () =>
            Stream.unwrap(
              Effect.map(Clock.currentTimeMillis, (now) => {
                opened.push(now);

                const frame =
                  opened.length === 3 ? occurrence("u1") : Failed.make({});

                return Stream.make(
                  Checked.make({ cursor: null, drained: false }),
                  frame
                ).pipe(
                  Stream.concat(Stream.fail(new Blip())),
                  readOn("RPC", Changed.name, true)
                );
              })
            ),
          transient: Predicate.isTagged("Blip"),
        };

        const received: string[] = [];
        const signals: string[] = [];
        const store = Event.memoryCursors();

        const watched = yield* watching(transport, {
          mode: "stream",
          synchronize: true,
          reconnect: Schedule.recurs(2),
          resume: { store },
          onWatch: (signal) =>
            Effect.sync(() => {
              signals.push(signal);
              throw new Error("Observer failed");
            }),
        }).pipe(
          Stream.runForEach((item) =>
            Effect.sync(() => {
              received.push(
                item._tag === "Occurrence" ? item.eventId : item._tag
              );
            })
          ),
          Effect.provide(Logger.layer([])),
          Effect.exit,
          Effect.forkChild
        );

        yield* TestClock.adjust("10 seconds");

        expect(opened).toStrictEqual([0, 1000, 3000, 4000, 6000]);

        const exit = yield* Fiber.join(watched);

        expect(received).toStrictEqual(["CatchingUp", "u1"]);
        expect(signals).toStrictEqual([
          "retry",
          "retry",
          "progress",
          "retry",
          "retry",
          "exhausted",
        ]);
        expect(yield* store.get(Changed.name)).toBe("u1");
        expect(Exit.findErrorOption(exit)).toStrictEqual(
          Option.some(new Blip())
        );
      })
  );

  it.effect(
    "report a quiet checkpoint before saving cursors, not exhaustion on a subsequent refusal",
    () =>
      Effect.gen(function* () {
        const refusal = refused("poll");
        const dropped = Stream.fail(new Blip());

        const attempts = [
          Stream.make(occurrence("u1")).pipe(Stream.concat(dropped)),
          dropped,
          Stream.make(Checked.make({ cursor: "u1" })).pipe(
            Stream.concat(dropped)
          ),
          dropped,
        ];

        const transport: Transport<Blip | Event.SubscriptionError, never> = {
          name: Changed.name,
          poll: () => Effect.die("A streamed watch polled"),
          stream: () => attempts.shift() ?? Stream.fail(refusal),
          transient: Predicate.isTagged("Blip"),
        };

        const history: string[] = [];

        const record = recordIn(history);

        const watched = yield* watching(transport, {
          reconnect: Schedule.recurs(2),
          resume: {
            key: Changed.name,
            store: {
              get: () => Effect.undefined,
              set: (_, cursor) => record(cursor),
            },
          },
          onWatch: record,
        }).pipe(
          Stream.runDrain,
          Effect.flip,
          Effect.provide(Logger.layer([])),
          Effect.forkChild
        );

        yield* TestClock.adjust("10 seconds");
        expect(yield* Fiber.join(watched)).toStrictEqual(refusal);
        expect(history).toStrictEqual([
          "progress",
          "retry",
          "retry",
          "progress",
          "u1",
          "u1",
          "retry",
          "retry",
        ]);
      })
  );

  it.effect(
    "bracket a duplicate-only replay after a clean reopen without reporting a retry",
    () =>
      Effect.gen(function* () {
        const signals: string[] = [];

        const page = Stream.make(
          occurrence("u1"),
          Checked.make({ cursor: "u1", drained: true })
        );

        const transport: Transport<never, never> = {
          name: Changed.name,
          poll: () => Effect.die("A streamed watch polled"),
          stream: (cursor) =>
            cursor === null ? page : Stream.concat(page, Stream.never),
          transient: () => false,
        };

        const items: string[] = [];

        const reader = yield* watching(transport, {
          synchronize: true,
          onWatch: recordIn(signals),
        }).pipe(
          Stream.runForEach((item) => recordIn(items)(item._tag)),
          Effect.forkChild
        );

        yield* TestClock.adjust("1500 millis");
        yield* Fiber.interrupt(reader);
        expect(items).toStrictEqual([
          "CatchingUp",
          "Occurrence",
          "CaughtUp",
          "CatchingUp",
          "CaughtUp",
        ]);
        expect(signals).not.toContain("retry");
      })
  );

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

  it.effect(
    "wait the reconnect schedule's delay where it is longer than their own",
    () =>
      Effect.gen(function* () {
        const opened: number[] = [];

        const transport: Transport<Blip, never> = {
          name: Changed.name,
          poll: () => Effect.die("A streamed watch polled"),
          stream: () =>
            Stream.unwrap(
              Effect.map(Clock.currentTimeMillis, (now) => {
                opened.push(now);

                return opened.length < 4
                  ? Stream.fail(new Blip())
                  : Stream.make(occurrence("u1"));
              })
            ),
          transient: Predicate.isTagged("Blip"),
        };

        const watched = yield* watching(transport, {
          mode: "stream",
          reconnect: Schedule.spaced("5 seconds"),
        }).pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provide(Logger.layer([])),
          Effect.forkChild
        );

        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(watched);

        expect(opened).toStrictEqual([0, 5000, 10_000, 15_000]);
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

  it.effect(
    "fails, polling nothing, on another refusal or where it was told to stream",
    () =>
      Effect.gen(function* () {
        const polledFrom: Array<string | null> = [];

        const failures = yield* Effect.forEach(
          [
            [refused("poll"), undefined],
            [refused("push"), "stream"],
          ] as const,
          ([refusal, mode]) =>
            watching(pushing(refusal, polledFrom), { cursor: "u0", mode }).pipe(
              Stream.runDrain,
              Effect.flip
            )
        );

        expect(failures).toStrictEqual([refused("poll"), refused("push")]);
        expect(polledFrom).toStrictEqual([]);
      })
  );
});
