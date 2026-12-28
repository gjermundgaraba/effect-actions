import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Deferred, Effect, Fiber, Layer, Queue } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

import { roomHeader } from "../src/chat/Chat.js";
import { MessageStore } from "../src/chat/store.js";
import { followRoom } from "../src/live.js";
import type { View } from "../src/live.js";
import { connect } from "../src/page.js";
import { rpc } from "../src/routes.js";
import { Rpc } from "../src/Rpc.js";

const socket = rpc.pipe(
  Layer.provide(RpcServer.layerProtocolWebsocket({ path: "/rpc" })),
  Layer.provide(RpcSerialization.layerJson)
);

const listening = HttpRouter.serve(socket, {
  disableLogger: true,
  disableListenLog: true,
}).pipe(
  Layer.provideMerge(
    NodeHttpServer.layer(createServer, {
      host: "127.0.0.1",
      port: 0,
    })
  ),
  Layer.provide([MessageStore.layerMemory, Event.layerMemory])
);

const chat = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer;
  const url = HttpServer.formatAddress(server.address).replace("http", "ws");

  return yield* Effect.acquireRelease(
    Effect.sync(() => connect(`${url}/rpc`)),
    (page) =>
      Effect.promise(async () => {
        await page.close();
      })
  );
});

describe("the chat, over a WebSocket", () => {
  it.effect(
    "answers the page's client on a listening port, each call as its token names",
    () =>
      Effect.gen(function* () {
        const page = yield* chat;

        const posted = yield* Effect.promise(
          async () => await page.room("lobby", "ada").post("Deploying at noon.")
        );

        expect(posted).toStrictEqual({
          id: 1,
          author: "ada",
          text: "Deploying at noon.",
        });
        expect(
          yield* Effect.promise(
            async () => await page.room("lobby", "grace").read(0)
          )
        ).toStrictEqual({
          access: "member",
          messages: [posted],
        });
      }).pipe(Effect.scoped, Effect.provide(listening))
  );

  it.effect(
    "delivers a post to a page watching the room on the same socket, until it stops",
    () =>
      Effect.gen(function* () {
        const page = yield* chat;
        const received = yield* Deferred.make<string>();
        const stopped = yield* Deferred.make<string>();

        const stop = page.room("lobby", "grace").watch(
          0,
          (message) => {
            if (message._tag === "Occurrence") {
              Deferred.doneUnsafe(received, Effect.succeed(message.data.text));
            }
          },
          (why) => {
            Deferred.doneUnsafe(stopped, Effect.succeed(why));
          }
        );

        yield* Effect.promise(
          async () => await page.room("lobby", "ada").post("Deploying at noon.")
        );

        expect(yield* Deferred.await(received)).toBe("Deploying at noon.");

        stop();

        expect(yield* Deferred.await(stopped)).toBe("stopped");
      }).pipe(Effect.scoped, Effect.provide(listening))
  );

  it.live(
    "keeps the sibling live when one reader leaves and catches up after a quiet reconnect",
    () =>
      HttpServer.addressFormattedWith((address) =>
        Effect.gen(function* () {
          const sockets: WebSocket[] = [];

          const client = yield* ActionRpc.socketClient(Rpc, {
            url: `${address.replace(/^http/u, "ws")}/rpc`,
            webSocket: (url) => {
              const ws = new globalThis.WebSocket(url);
              sockets.push(ws);

              return ws;
            },
          });

          const inLobby = RpcClient.withHeaders({
            authorization: "Bearer ada",
            [roomHeader]: "lobby",
          });

          const { postMessage, deleteMessage } = client;

          const posted = yield* postMessage({ text: "Deploying." }).pipe(
            inLobby
          );

          const lobby = yield* Queue.unbounded<View | null>();
          const ops = yield* Queue.unbounded<View | null>();

          const reader = (name: string, queue: Queue.Queue<View | null>) =>
            followRoom(client, name, "ada", (view) =>
              Queue.offer(queue, view).pipe(Effect.asVoid)
            ).pipe(Effect.forkScoped);

          const left = yield* reader("ops", ops);
          yield* reader("lobby", lobby);

          expect(yield* Queue.takeN(ops, 2)).toStrictEqual([
            { current: false, messages: [] },
            { current: true, messages: [] },
          ]);
          expect(yield* Queue.takeN(lobby, 2)).toStrictEqual([
            { current: false, messages: [posted] },
            { current: true, messages: [posted] },
          ]);
          expect(sockets).toHaveLength(1);

          yield* Fiber.interrupt(left);

          expect(yield* Queue.take(ops)).toBeNull();

          yield* deleteMessage({ id: posted.id }).pipe(inLobby);

          expect(yield* Queue.take(lobby)).toStrictEqual({
            current: true,
            messages: [],
          });
          expect(sockets).toHaveLength(1);

          sockets[0]?.close(3001);

          expect(yield* Queue.takeN(lobby, 2)).toStrictEqual([
            { current: false, messages: [] },
            { current: true, messages: [] },
          ]);
        }).pipe(Effect.scoped)
      ).pipe(Effect.provide(listening))
  );
});
