import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import {
  DateTime,
  Effect,
  Exit,
  Fiber,
  PubSub,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";

import { makeMessages, Posted, settle, texts } from "../support/events.js";
import type { Message } from "../support/events.js";

const Key = Schema.UndefinedOr(Schema.Literals(["a", "b"]));

const Published = Schema.Struct({ key: Key, text: Schema.String });

const logged = Event.implement(Posted, {
  log: {},
  key: ({ channel }) => channel,
  match: ({ channel }, data) =>
    channel === undefined || data.channel === channel,
});

describe("Event.Events.notify", () => {
  it.effect(
    "reads again at once for a notify that arrives while a read runs",
    () =>
      Effect.gen(function* () {
        const events = yield* Event.Events;
        const messages: Message[] = [];
        let reads = 0;

        const racing = Event.implement(Posted, {
          check: (_input, cursor) =>
            Effect.gen(function* () {
              reads += 1;

              const seen = cursor === null ? messages.length : Number(cursor);

              const page = {
                cursor: String(messages.length),
                events: messages
                  .slice(seen)
                  .map((data) => ({ eventId: data.id, data })),
              };

              if (reads === 2) {
                messages.push({ id: "m1", channel: "general", text: "one" });
                yield* events.notify(Posted);
              }

              return page;
            }),
        });

        const client = yield* Action.client(racing);

        const watching = yield* client
          .watch(Posted, {})
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        yield* settle;
        yield* events.notify(Posted);
        yield* settle;

        expect(watching.pollUnsafe()).toBeDefined();
        expect(texts(yield* Fiber.join(watching))).toStrictEqual(["one"]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "wakes the subscribers of the key notified, and those following every key",
    () =>
      Effect.gen(function* () {
        const store = makeMessages();
        const client = yield* Action.client(store.implementation);
        const events = yield* Event.Events;

        const general = yield* client
          .watch(Posted, { channel: "general" })
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        const everywhere = yield* client
          .watch(Posted, {})
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        yield* client
          .watch(Posted, { channel: "random" })
          .pipe(Stream.runDrain, Effect.forkChild);
        yield* settle;

        const randomReads = store.readsOf("random");

        store.post("general", "one");
        yield* events.notify(Posted, { key: "general" });

        expect([
          texts(yield* Fiber.join(general)),
          texts(yield* Fiber.join(everywhere)),
        ]).toStrictEqual([["one"], ["one"]]);
        expect(store.readsOf("random")).toBe(randomReads);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

const stamps = (received: ReadonlyArray<Event.Received<typeof Posted>>) =>
  received.map((item) =>
    item._tag === "Gap"
      ? "gap"
      : [item.eventId, DateTime.toEpochMillis(item.timestamp)]
  );

describe("Event.Events.publish", () => {
  it.effect(
    "gives a published occurrence without an id or time its cursor and when it was published, for every subscriber and replay",
    () =>
      Effect.gen(function* () {
        const client = yield* Action.client(logged);
        const events = yield* Event.Events;

        const watching = client
          .watch(Posted, {})
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        const [first, second] = [yield* watching, yield* watching];

        yield* settle;
        yield* TestClock.adjust("1 minute");
        yield* events.publish(Posted, {
          data: { id: "m1", channel: "general", text: "one" },
        });
        yield* TestClock.adjust("1 minute");

        const replayed = yield* client
          .watch(Posted, {}, { cursor: "elsewhere:1" })
          .pipe(Stream.take(2), Stream.drop(1), Stream.runCollect);

        const delivered = yield* Fiber.join(first);
        const [one] = delivered;

        if (one?._tag !== "Occurrence") {
          throw new Error("Expected an occurrence");
        }

        expect(
          [delivered, yield* Fiber.join(second), replayed].map(stamps)
        ).toStrictEqual([
          [[one.cursor, 60_000]],
          [[one.cursor, 60_000]],
          [[one.cursor, 60_000]],
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect.prop(
    "gives each subscriber exactly the occurrences published or emitted to its key or to none, in order",
    {
      published: Schema.Array(Published).check(Schema.isMaxLength(12)),
      channel: Key,
      emitted: Schema.Boolean,
    },
    ({ published, channel, emitted }) =>
      Effect.gen(function* () {
        const upstream = yield* PubSub.unbounded<
          Event.Emitted<typeof Posted> & Event.KeyOptions
        >();

        const keyed = Event.implement(Posted, {
          log: emitted ? { emit: Stream.fromPubSub(upstream) } : {},
          key: (input) => input.channel,
        });

        const client = yield* Action.client(keyed);
        const events = yield* Event.Events;

        const expected = published.filter(
          ({ key }) =>
            key === undefined || channel === undefined || key === channel
        );

        const watching = yield* client
          .watch(Posted, channel === undefined ? {} : { channel })
          .pipe(
            Stream.take(expected.length),
            Stream.runCollect,
            Effect.forkChild
          );

        yield* settle;

        for (const [index, { key, text }] of published.entries()) {
          const data = { id: `m${index}`, channel: key ?? "", text };

          yield* emitted
            ? PubSub.publish(upstream, { data, key })
            : events.publish(
                Posted,
                { data },
                key === undefined ? undefined : { key }
              );
        }

        expect(texts(yield* Fiber.join(watching))).toStrictEqual(
          expected.map(({ text }) => text)
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

describe("Event.Events", () => {
  it.effect(
    "keeps a log source's log beyond the build attached to it, a cursor resuming in the next",
    () =>
      Effect.gen(function* () {
        const events = yield* Event.Events;

        const first = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* Action.client(logged);

            const watching = yield* client
              .watch(Posted, {})
              .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

            yield* settle;
            yield* events.publish(Posted, {
              data: { id: "m1", channel: "general", text: "one" },
            });

            return yield* Fiber.join(watching);
          })
        );

        yield* events.publish(Posted, {
          data: { id: "m2", channel: "general", text: "two" },
        });

        const [one] = first;

        if (one?._tag !== "Occurrence") {
          throw new Error("Expected an occurrence");
        }

        const client = yield* Action.client(logged);

        const resumed = yield* client
          .watch(Posted, {}, { cursor: one.cursor })
          .pipe(Stream.take(1), Stream.runCollect);

        expect(texts(resumed)).toStrictEqual(["two"]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "feeds a log from one implementation's emit at a time, past its release, losing nothing published as it is released",
    () =>
      Effect.gen(function* () {
        const upstream = yield* PubSub.unbounded<Message>();

        const emitted = () =>
          Event.implement(Posted, {
            log: {
              emit: Stream.fromPubSub(upstream).pipe(
                Stream.map((data) => ({ data }))
              ),
            },
          });

        const released = yield* Scope.make();

        yield* Action.client(emitted()).pipe(Scope.provide(released));

        const watcher = yield* Action.client(emitted());

        yield* Action.client(emitted());

        const watching = yield* watcher
          .watch(Posted, {})
          .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

        yield* settle;
        yield* PubSub.publish(upstream, {
          id: "m1",
          channel: "general",
          text: "one",
        });
        yield* settle;
        yield* Scope.close(released, Exit.void);
        yield* PubSub.publish(upstream, {
          id: "m2",
          channel: "general",
          text: "two",
        });

        expect(texts(yield* Fiber.join(watching))).toStrictEqual([
          "one",
          "two",
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});
