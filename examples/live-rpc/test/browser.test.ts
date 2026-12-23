import { describe, expect, it } from "@effect/vitest";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer, Stream } from "effect";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

import { openChat } from "../src/browser.js";
import { MessageStore } from "../src/chat/store.js";
import { rpc } from "../src/routes.js";

const served = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
  Layer.provide(RpcSerialization.layerNdjson),
  Layer.provide(
    Testing.layer(
      rpc.pipe(
        Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
        Layer.provide(RpcSerialization.layerNdjson)
      )
    )
  ),
  Layer.provide([MessageStore.layerMemory, Event.layerMemory])
);

describe("the page's client", () => {
  it.effect(
    "posts and reads in the room it names, as the member its token names",
    () =>
      Effect.gen(function* () {
        const chat = yield* openChat;

        const first = yield* chat
          .room("lobby", "ada")
          .post("Deploying at noon.");

        const second = yield* chat.room("lobby", "grace").post("Ready.");

        yield* chat.room("ops", "ada").post("Disk is full.");

        expect(first).toStrictEqual({
          id: 1,
          author: "ada",
          text: "Deploying at noon.",
        });
        expect(yield* chat.room("lobby", "grace").read(first.id)).toStrictEqual(
          {
            access: "member",
            messages: [second],
          }
        );
        expect(yield* chat.rooms).toStrictEqual([
          { name: "lobby", messages: 2 },
          { name: "ops", messages: 1 },
        ]);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "streams the posts after what the page read, one posted in between included",
    () =>
      Effect.gen(function* () {
        const chat = yield* openChat;
        const lobby = chat.room("lobby", "grace");

        yield* chat.room("lobby", "ada").post("Deploying at noon.");

        const { messages } = yield* lobby.read(0);

        yield* chat.room("lobby", "ada").post("Done.");

        const watched = yield* lobby
          .messages(messages.at(-1)?.id ?? 0)
          .pipe(Stream.take(1), Stream.runCollect);

        expect(watched).toMatchObject([
          { _tag: "Occurrence", data: { id: 2, text: "Done." } },
        ]);
      }).pipe(Effect.provide(served))
  );
});
