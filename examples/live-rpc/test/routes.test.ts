import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Fiber, Latch, Layer, Queue, Stream } from "effect";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";
import { TestClock } from "effect/testing";

import { MessagePosted, roomHeader } from "../src/chat/Chat.js";
import { MessageStore } from "../src/chat/store.js";
import { followRoom, RepeatedGap } from "../src/live.js";
import type { View } from "../src/live.js";
import { rpc } from "../src/routes.js";
import { Rpc } from "../src/Rpc.js";

const server = rpc.pipe(
  Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
  Layer.provide(RpcSerialization.layerNdjson)
);

const served = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
  Layer.provide(RpcSerialization.layerNdjson),
  Layer.provide(Testing.layer(server)),
  Layer.provide([MessageStore.layerMemory, Event.layerMemory])
);

const as = (token: string) =>
  RpcClient.withHeaders({ authorization: `Bearer ${token}` });

const inRoom = (room: string) => RpcClient.withHeaders({ [roomHeader]: room });

describe("the chat, over RPC", () => {
  it.effect(
    "answers the public rpc without a token and refuses a protected rpc without a known token",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);
        const signedOut = yield* Effect.flip(client.readMessages({ after: 0 }));

        const stranger = yield* Effect.flip(
          client.readMessages({ after: 0 }).pipe(as("mallory"))
        );

        expect(yield* client.listRooms()).toStrictEqual({ rooms: [] });
        expect(signedOut).toBeInstanceOf(Action.Unauthenticated);
        expect(signedOut.message).toBe("A bearer token is required.");
        expect(stranger).toBeInstanceOf(Action.Unauthenticated);
        expect(stranger.message).toBe("Unknown demo token.");
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "authenticates each call by its own token: two callers on one client",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        yield* client
          .postMessage({ text: "Deploying at noon." })
          .pipe(as("ada"));
        yield* client.postMessage({ text: "Ready." }).pipe(as("grace"));

        expect(
          yield* client.readMessages({ after: 0 }).pipe(as("grace"))
        ).toStrictEqual({
          messages: [
            { id: 1, author: "ada", text: "Deploying at noon." },
            { id: 2, author: "grace", text: "Ready." },
          ],
        });
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "gives each call the room its header names, and the lobby when it names none",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        yield* client
          .postMessage({ text: "Disk is full." })
          .pipe(as("ada"), inRoom("ops"));
        yield* client.postMessage({ text: "Hello." }).pipe(as("ada"));

        expect(
          yield* client
            .readMessages({ after: 0 })
            .pipe(as("ada"), inRoom("ops"))
        ).toStrictEqual({
          messages: [{ id: 1, author: "ada", text: "Disk is full." }],
        });
        expect(
          yield* client
            .readMessages({ after: 0 })
            .pipe(as("ada"), inRoom("lobby"))
        ).toStrictEqual({
          messages: [{ id: 1, author: "ada", text: "Hello." }],
        });
      }).pipe(Effect.provide(served))
  );

  it.effect("refuses a member a room they have not joined, naming it", () =>
    Effect.gen(function* () {
      const client = yield* ActionRpc.client(Rpc);

      const read = client
        .readMessages({ after: 0 })
        .pipe(as("grace"), inRoom("ops"));

      const refused = yield* Effect.flip(read);

      expect(refused).toBeInstanceOf(Action.Forbidden);
      expect(refused.message).toBe("Not a member of ops.");
    }).pipe(Effect.provide(served))
  );

  it.effect(
    "streams a room's posts to a member watching it, the room named by its header",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        const watching = yield* client
          .watch(MessagePosted, {})
          .pipe(
            Stream.take(1),
            Stream.runCollect,
            as("grace"),
            inRoom("lobby"),
            Effect.forkChild
          );

        yield* Effect.repeat(TestClock.adjust("0 millis"), { times: 10 });
        yield* client
          .postMessage({ text: "Disk is full." })
          .pipe(as("ada"), inRoom("ops"));
        yield* client
          .postMessage({ text: "Ready." })
          .pipe(as("ada"), inRoom("lobby"));

        expect(yield* Fiber.join(watching)).toMatchObject([
          {
            _tag: "Occurrence",
            data: { id: 1, author: "ada", text: "Ready." },
          },
        ]);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "refuses a watch of a room the member has not joined, as it starts",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        const refused = yield* Effect.flip(
          Stream.runDrain(client.watch(MessagePosted, {})).pipe(
            as("grace"),
            inRoom("ops")
          )
        );

        expect(refused).toBeInstanceOf(Action.Forbidden);
        expect(refused).toMatchObject({ message: "Not a member of ops." });
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "replaces an expired snapshot, replaying changes made during the reload before going current",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);
        const expired = yield* client.snapshot().pipe(as("ada"));

        const posts = yield* Effect.forEach(
          Array.from({ length: 11 }, (_, index) => String(index)),
          (text) => client.postMessage({ text }).pipe(as("ada"))
        );

        let first = true;

        const snapshot = Effect.fnUntraced(function* () {
          if (first) {
            first = false;

            return expired;
          }

          const fresh = yield* client.snapshot();
          yield* client.postMessage({ text: "During reload" });

          return fresh;
        });

        const views = yield* Queue.unbounded<View | null>();

        const reader = yield* followRoom(
          { watch: client.watch, snapshot },
          "lobby",
          "ada",
          (view) => Queue.offer(views, view).pipe(Effect.asVoid)
        ).pipe(Effect.forkChild);

        const messages = [
          ...posts,
          { id: 12, text: "During reload", author: "ada" },
        ];

        expect(yield* Queue.takeN(views, 5)).toStrictEqual([
          { current: false, messages: [] },
          { current: false, messages: [] },
          { current: false, messages: posts },
          { current: false, messages },
          { current: true, messages },
        ]);
        yield* Fiber.interrupt(reader);

        const failed = yield* Effect.flip(
          followRoom(
            { watch: client.watch, snapshot: () => Effect.succeed(expired) },
            "lobby",
            "ada",
            () => Effect.void
          )
        );

        expect(failed).toBeInstanceOf(RepeatedGap);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "cancels an in-flight reload before switching to a member refused the room",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        const post = yield* client
          .postMessage({ text: "Private" })
          .pipe(as("ada"), inRoom("ops"));

        const reloading = yield* Latch.make();
        const release = yield* Latch.make();
        let first = true;

        const snapshot = Effect.fnUntraced(function* () {
          const state = yield* client.snapshot();

          if (first) {
            first = false;

            return { ...state, cursor: "before restart" };
          }

          yield* reloading.open;
          yield* release.await;

          return state;
        });

        const views: Array<View | null> = [];

        const show = (view: View | null) =>
          Effect.sync(() => {
            views.push(view);
          });

        const ada = yield* followRoom(
          { watch: client.watch, snapshot },
          "ops",
          "ada",
          show
        ).pipe(Effect.forkChild);

        yield* reloading.await;
        yield* Fiber.interrupt(ada);

        const refused = yield* Effect.flip(
          followRoom(client, "ops", "grace", show)
        );

        expect(refused).toBeInstanceOf(Action.Forbidden);
        yield* release.open;
        expect(views).toStrictEqual([
          { current: false, messages: [post] },
          { current: false, messages: [] },
          null,
          null,
        ]);
      }).pipe(Effect.provide(served))
  );
});
