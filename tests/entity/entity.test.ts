import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Cause, Effect, Exit, Layer, Schema, Stream } from "effect";
import { Entity, ShardingConfig, TestRunner } from "effect/cluster";

import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionEntity from "../../src/entity/ActionEntity.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import {
  makeRooms,
  Posted,
  Room,
  signIn,
  onTestRunner,
} from "../support/rooms.js";
import { signedInAs, unaryOf } from "../support/rpc.js";

const roomClient = ActionEntity.client(Room);

const Page = Schema.Struct({
  events: Schema.Array(
    Schema.Struct({ data: Schema.Struct({ text: Schema.String }) })
  ),
  cursor: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean,
  hasMore: Schema.Boolean,
  nextPollMs: Schema.Finite,
});

const decodePage = Schema.decodeUnknownEffect(Page);

const poll = (entityId: string, cursor: string | null, maxEvents?: number) =>
  Effect.gen(function* () {
    const rpcs = yield* Room.client;

    const answer = rpcs(entityId)["room.posted/poll"]?.({
      input: { room: entityId },
      cursor,
      ...(maxEvents === undefined ? {} : { maxEvents }),
    });

    const { events, ...page } = yield* decodePage(
      yield* unaryOf(answer, "room.posted/poll")
    );

    return { ...page, texts: events.map(({ data }) => data.text) };
  });

const otherThanLobby = Arbitrary.schema(Schema.String).pipe(
  Arbitrary.filter((named) => named !== "lobby")
);

describe("ActionEntity's log sources on Entity.makeTestClient", () => {
  it.effect(
    "dies as it builds an entity whose log source has an emit stream, naming Events.publish",
    () => {
      const rooms = makeRooms();

      const emitting = Event.implement(Posted, {
        log: { emit: Stream.never },
        key: ({ room: named }) => named,
      });

      const [echoing, actions, tallying] = rooms.implementations;

      return Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.gen(function* () {
            const clientFor = yield* Entity.makeTestClient(
              Room,
              ActionEntity.layer(Room, [echoing, actions, tallying, emitting])
            );

            const { read } = yield* clientFor("lobby");

            return yield* unaryOf(read?.({ room: "lobby" }), "read");
          }).pipe(Effect.scoped)
        );

        expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").toContain(
          "a cluster entity runs no log source's emit stream"
        );
      }).pipe(
        Effect.provide([ShardingConfig.layer(), signIn, Event.layerMemory])
      );
    }
  );
});

const Count = Action.make("count", {
  description: "Answer how many builds its implementation ran.",
  input: { room: Schema.String },
  success: Schema.Int,
  readOnly: true,
  caller: Action.Anyone,
});

const Counter = ActionEntity.make("Counter", [Count], {
  key: ({ room }) => room,
});

describe("ActionEntity under Action.layer", () => {
  it.live(
    "builds each entity id's implementations itself, sharing no build with Action.layer above it",
    () => {
      let builds = 0;

      const counting = Action.implement(
        Count,
        Effect.sync(() => {
          builds += 1;

          return () => Effect.succeed(builds);
        })
      );

      return Effect.gen(function* () {
        const clientOf = yield* ActionEntity.client(Counter);
        const before = builds;

        yield* clientOf.count({ room: "a" });
        yield* clientOf.count({ room: "b" });
        yield* clientOf.count({ room: "a" });

        expect(before).toBe(1);
        expect(builds).toBe(3);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ActionEntity.layer(Counter, counting).pipe(
            Layer.provideMerge(TestRunner.layer),
            Layer.provideMerge(Action.layer(counting))
          )
        )
      );
    }
  );
});

describe("ActionEntity on a TestRunner", () => {
  it.live.prop(
    "refuses any key other than the entity's with Forbidden, its handler never running",
    [otherThanLobby],
    ([other]) => {
      const rooms = makeRooms();

      return Effect.gen(function* () {
        const lobby = (yield* Room.client)("lobby");
        const named = { room: other };

        const refusedOf = (tag: string, payload: Schema.Json) => {
          const answer = lobby[tag]?.(payload, {
            headers: { authorization: "Bearer alice" },
          });

          if (Effect.isEffect(answer)) {
            return Effect.flip(answer);
          }

          return answer !== undefined && Stream.isStream(answer)
            ? Effect.flip(Stream.runDrain(answer))
            : Effect.die(new Error(`no rpc ${tag}`));
        };

        const refusals = [
          yield* refusedOf("read", named),
          yield* refusedOf("shut", named),
          yield* refusedOf("boom", named),
          yield* refusedOf("echo", {
            ...named,
            payload: { text: "", amount: 0, count: 0, level: "low", tags: [] },
          }),
          yield* refusedOf("post", { ...named, text: "hi" }),
          yield* refusedOf("tally", { ...named, upTo: 2 }),
          yield* refusedOf(ActionRpc.pollTag(Posted.name), {
            input: named,
            cursor: null,
          }),
        ];

        for (const refused of refusals) {
          expect(refused).toMatchObject({ json: { _tag: "Forbidden" } });
        }

        expect(rooms.ran).toStrictEqual({
          echo: 0,
          post: 0,
          read: 0,
          tally: 0,
          builds: 1,
        });
      }).pipe(Effect.scoped, Effect.provide(onTestRunner(rooms)));
    },
    { timeout: 30_000, arbitrary: { runs: 50 } }
  );

  it.live.prop(
    "sends each call and watch of the typed client to the entity its input's key names",
    [otherThanLobby],
    ([other]) => {
      const rooms = makeRooms();

      return Effect.gen(function* () {
        const client = yield* roomClient;

        yield* client
          .post({ room: other, text: "hi" })
          .pipe(signedInAs("alice"));

        const there = yield* client.read({ room: other });
        const lobby = yield* client.read({ room: "lobby" });

        const watched = yield* Stream.runHead(
          client
            .watch(Posted, { room: other }, { cursor: "0" })
            .pipe(Stream.filter(({ _tag }) => _tag === "Occurrence"))
        );

        expect(there).toStrictEqual({ entity: other, texts: ["hi"] });
        expect(lobby).toStrictEqual({ entity: "lobby", texts: [] });
        expect(watched).toMatchObject({
          _tag: "Some",
          value: { _tag: "Occurrence", data: { text: "hi" } },
        });
        expect(rooms.ran.builds).toBe(2);
      }).pipe(Effect.scoped, Effect.provide(onTestRunner(rooms)));
    },
    { timeout: 30_000, arbitrary: { runs: 20 } }
  );

  it.live("authenticates each call from the headers its client sends", () => {
    const rooms = makeRooms();

    return Effect.gen(function* () {
      const lobby = yield* roomClient;
      const post = { room: "lobby", text: "hi" };

      const answered = yield* lobby.post(post).pipe(signedInAs("alice"));
      const anonymous = yield* Effect.flip(lobby.post(post));

      const unknown = yield* Effect.flip(
        lobby.post(post).pipe(signedInAs("mallory"))
      );

      const elsewhere = yield* Effect.flip(
        lobby.post({ room: "kitchen", text: "hi" })
      );

      expect(answered).toStrictEqual({ count: 1, by: "alice" });
      expect(anonymous).toBeInstanceOf(Action.Unauthenticated);
      expect(unknown).toBeInstanceOf(Action.Unauthenticated);
      expect(elsewhere).toBeInstanceOf(Action.Unauthenticated);
      expect(rooms.ran.post).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(onTestRunner(rooms)));
  });

  it.live(
    "answers a defect with Internal server error, and its next call on the same handlers",
    () => {
      const rooms = makeRooms();

      return Effect.gen(function* () {
        const lobby = yield* roomClient;

        const died = yield* Effect.exit(lobby.boom({ room: "lobby" }));
        const read = yield* lobby.read({ room: "lobby" });

        expect(Exit.isFailure(died) && Cause.hasDies(died.cause)).toBe(true);
        expect(
          String(Exit.isFailure(died) && Cause.squash(died.cause))
        ).toContain("Internal server error");
        expect(read).toStrictEqual({ entity: "lobby", texts: [] });
        expect(rooms.ran.builds).toBe(1);
      }).pipe(
        Effect.timeout("5 seconds"),
        Effect.scoped,
        Effect.provide(onTestRunner(rooms))
      );
    }
  );

  it.live(
    "answers an event's poll rpc past a cursor, and a watch follows it",
    () =>
      Effect.gen(function* () {
        const a = yield* roomClient;

        const start = yield* poll("a", null);

        for (const text of ["one", "two", "three"]) {
          yield* a.post({ room: "a", text }).pipe(signedInAs("alice"));
        }

        const first = yield* poll("a", start.cursor);
        const second = yield* poll("a", first.cursor);

        const watched = yield* a
          .watch(Posted, { room: "a" }, { cursor: start.cursor })
          .pipe(Stream.take(3), Stream.runCollect);

        expect(start.texts).toStrictEqual([]);
        expect(first.texts).toStrictEqual(["one", "two", "three"]);
        expect(second.texts).toStrictEqual([]);
        expect(
          watched.map((received) =>
            received._tag === "Occurrence" ? received.data.text : "gap"
          )
        ).toStrictEqual(["one", "two", "three"]);
      }).pipe(Effect.scoped, Effect.provide(onTestRunner(makeRooms())))
  );

  it.live(
    "answers a poll page with hasMore past maxEvents, truncated for a cursor its log never minted, and a 5-second nextPollMs",
    () =>
      Effect.gen(function* () {
        const a = yield* roomClient;

        const start = yield* poll("a", null);

        for (const text of ["one", "two", "three"]) {
          yield* a.post({ room: "a", text }).pipe(signedInAs("alice"));
        }

        const first = yield* poll("a", start.cursor, 2);
        const rest = yield* poll("a", first.cursor, 2);
        const foreign = yield* poll("a", "minted-elsewhere");

        expect(start).toMatchObject({
          texts: [],
          truncated: false,
          hasMore: false,
          nextPollMs: 5000,
        });
        expect(first).toMatchObject({
          texts: ["one", "two"],
          truncated: false,
          hasMore: true,
          nextPollMs: 5000,
        });
        expect(rest).toMatchObject({
          texts: ["three"],
          truncated: false,
          hasMore: false,
        });
        expect(foreign).toMatchObject({ truncated: true, hasMore: false });
        expect(foreign.cursor).toBe(rest.cursor);
      }).pipe(Effect.scoped, Effect.provide(onTestRunner(makeRooms())))
  );
});
