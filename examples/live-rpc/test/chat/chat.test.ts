import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect, Fiber, flow, Stream } from "effect";
import { TestClock } from "effect/testing";

import { MessagePosted, NotAuthor } from "../../src/chat/Chat.js";
import { messageEvents } from "../../src/chat/events.js";
import { messages } from "../../src/chat/handlers.js";
import { CurrentRoom } from "../../src/chat/room.js";
import { MessageStore } from "../../src/chat/store.js";
import { CurrentMember } from "../../src/identity/Identity.js";
import { demoMembers } from "../../src/identity/members.js";

const as = (member: keyof typeof demoMembers, room: string) =>
  flow(
    Effect.provideService(CurrentMember, demoMembers[member]),
    Effect.provideService(CurrentRoom, room)
  );

const postAndWatch = (text: string, cursor: string) =>
  Effect.gen(function* () {
    const client = yield* Action.client([messages, messageEvents]);

    yield* client.postMessage({ text }).pipe(as("ada", "lobby"));

    return yield* client
      .watch(MessagePosted, {}, { cursor })
      .pipe(Stream.take(1), Stream.runCollect, as("grace", "lobby"));
  }).pipe(Effect.provide([MessageStore.layerMemory, Event.layerMemory]));

describe("messages, in process", () => {
  it.effect("lets only its author delete a message", () =>
    Effect.gen(function* () {
      const client = yield* Action.client(messages);

      const { id } = yield* client
        .postMessage({ text: "Oops." })
        .pipe(as("ada", "lobby"));

      expect(
        yield* Effect.flip(
          client.deleteMessage({ id }).pipe(as("grace", "lobby"))
        )
      ).toStrictEqual(new NotAuthor({ id }));

      yield* client.deleteMessage({ id }).pipe(as("ada", "lobby"));

      expect(
        yield* client.readMessages({ after: 0 }).pipe(as("grace", "lobby"))
      ).toStrictEqual({
        messages: [],
      });
    }).pipe(Effect.provide([MessageStore.layerMemory, Event.layerMemory]))
  );

  it.effect(
    "names the first message after a restart apart from the one before it",
    () =>
      Effect.gen(function* () {
        const firstReceived = Effect.gen(function* () {
          const client = yield* Action.client([messages, messageEvents]);

          const watching = yield* client
            .watch(MessagePosted, {})
            .pipe(
              Stream.take(1),
              Stream.runCollect,
              as("grace", "lobby"),
              Effect.forkChild
            );

          yield* TestClock.adjust("0 millis");
          yield* client
            .postMessage({ text: "Ready." })
            .pipe(as("ada", "lobby"));

          return yield* Fiber.join(watching);
        }).pipe(Effect.provide([MessageStore.layerMemory, Event.layerMemory]));

        const received = [...(yield* firstReceived), ...(yield* firstReceived)];

        expect(received).toMatchObject([
          { data: { id: 1 } },
          { data: { id: 1 } },
        ]);
        expect(
          new Set(
            received.map((each) =>
              each._tag === "Occurrence" ? each.eventId : ""
            )
          ).size
        ).toBe(2);
      })
  );

  it.effect(
    "answers a cursor from before a restart with a gap, however far the store has counted",
    () =>
      Effect.gen(function* () {
        const [before] = yield* postAndWatch("Before the restart.", "0");

        const after = yield* postAndWatch(
          "After the restart.",
          before?._tag === "Occurrence" ? (before.cursor ?? "") : ""
        );

        expect(before).toMatchObject({ _tag: "Occurrence", data: { id: 1 } });
        expect(after).toMatchObject([{ _tag: "Gap" }]);
      })
  );
});
