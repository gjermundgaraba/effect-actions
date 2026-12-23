import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Schema, Stream } from "effect";
import { Headers } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { TestClock } from "effect/testing";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import { verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { makeMessages, Posted, settle } from "../support/events.js";
import { overHttp, rpcRoutes, signedInAs } from "../support/rpc.js";
import { serve } from "../support/serve.js";

const Changed = Event.make("user.changed", {
  description: "A user of your tenant changed.",
  payload: { by: Schema.String },
  caller: CurrentActor,
});

const Counted = Event.make("counter.counted", {
  description: "A counter counted.",
  payload: { n: Schema.Int },
  caller: Action.Anyone,
});

const Login = Authentication.make("rpc-events.Login", CurrentActor);

const changes = Event.implement(
  Changed,
  {
    check: (_input, cursor) =>
      Effect.suspend(() =>
        cursor === "revoked"
          ? Effect.fail(new Action.Forbidden({ message: "Revoked." }))
          : Effect.map(CurrentActor, (actor) => ({
              cursor: cursor === null ? "0" : "revoked",
              events:
                cursor === null
                  ? []
                  : [{ eventId: `by-${actor.id}`, data: { by: actor.id } }],
            }))
      ),
  },
  {
    authorize: () =>
      Effect.flatMap(CurrentActor, (actor) =>
        actor.permissions.includes("users:write")
          ? Effect.void
          : Effect.fail(
              new Action.Forbidden({ message: "Requires users:write." })
            )
      ),
  }
);

const unchanged = () => Effect.succeed({ cursor: "0", events: [] });

const counts = Event.implement(Counted, {
  check: unchanged,
});

const Rpc = ActionRpc.make([Posted, Changed, Counted], {
  authentication: Login,
});

const clientTo = (handler: (request: Request) => Promise<Response>) =>
  RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
    Layer.provide(RpcSerialization.layerNdjson),
    Layer.provide(Testing.layer(handler))
  );

const cutAfterAnOccurrence = (response: Response) => {
  const decoder = new TextDecoder();

  return new Response(
    response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          controller.enqueue(chunk);

          if (decoder.decode(chunk).includes('"Occurrence"')) {
            controller.terminate();
          }
        },
      })
    ),
    { headers: response.headers }
  );
};

const served = (log = makeMessages()) =>
  overHttp(
    ActionRpc.layer(Rpc, [log.implementation, changes, counts]).pipe(
      Layer.provide(Authentication.layer(Login, verify))
    )
  );

describe("RPC events", () => {
  it.effect("streams what happened since a cursor, and from now", () =>
    Effect.gen(function* () {
      const log = makeMessages();

      log.post("general", "before");

      const watched = yield* Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        const fromCursor = yield* client
          .watch(Posted, { channel: "general" }, { cursor: "0" })
          .pipe(Stream.take(1), Stream.runCollect);

        const fromNow = yield* client
          .watch(Posted)
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

        yield* settle;
        log.post("general", "after");
        yield* TestClock.adjust("5 seconds");

        return [fromCursor, yield* Fiber.join(fromNow)];
      }).pipe(Effect.scoped, Effect.provide(served(log)));

      expect(watched).toMatchObject([
        [
          {
            _tag: "Occurrence",
            eventId: "m1",
            data: { text: "before" },
            cursor: "1",
          },
        ],
        [
          {
            _tag: "Occurrence",
            eventId: "m2",
            data: { text: "after" },
            cursor: "2",
          },
        ],
      ]);
    }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "watches a protected event as the message's caller, refused when it starts and later",
    () =>
      Effect.gen(function* () {
        const [changed, refused, revoked, signedOut] = yield* Effect.gen(
          function* () {
            const client = yield* ActionRpc.client(Rpc);
            const watch = client.watch(Changed, {}, { cursor: "1" });

            const revoking = yield* Effect.flip(Stream.runDrain(watch)).pipe(
              signedInAs("alice"),
              Effect.forkChild
            );

            yield* settle;
            yield* TestClock.adjust("5 seconds");

            return yield* Effect.all([
              watch.pipe(
                Stream.take(1),
                Stream.runCollect,
                signedInAs("alice")
              ),
              Effect.flip(Stream.runDrain(watch)).pipe(signedInAs("reader")),
              Fiber.join(revoking),
              Effect.flip(Stream.runDrain(watch)),
            ]);
          }
        ).pipe(Effect.scoped, Effect.provide(served()));

        expect(changed).toMatchObject([
          { eventId: "by-alice", data: { by: "alice" } },
        ]);
        expect(refused).toMatchObject({
          _tag: "Forbidden",
          message: "Requires users:write.",
        });
        expect(revoked).toMatchObject({
          _tag: "Forbidden",
          message: "Revoked.",
        });
        expect(signedOut).toMatchObject({ _tag: "Unauthenticated" });
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "serves the event types its `contracts` lists alone, a watch of another failing with NotServed, and a forced stream of it with Unsupported push",
    () =>
      Effect.gen(function* () {
        const log = makeMessages();

        log.post("general", "before");

        const [posted, counted, streamed] = yield* Effect.gen(function* () {
          const client = yield* ActionRpc.client(Rpc);

          return [
            yield* client
              .watch(Posted, {}, { cursor: "0" })
              .pipe(Stream.take(1), Stream.runCollect),
            yield* Effect.flip(Stream.runDrain(client.watch(Counted))),
            yield* Effect.flip(
              Stream.runDrain(client.watch(Counted, {}, { mode: "stream" }))
            ),
          ] as const;
        }).pipe(
          Effect.scoped,
          Effect.provide(
            overHttp(
              ActionRpc.layer(Rpc, [log.implementation, changes, counts], {
                contracts: [Posted],
              })
            )
          )
        );

        expect(posted).toMatchObject([
          { _tag: "Occurrence", eventId: "m1", cursor: "1" },
        ]);
        expect(counted).toMatchObject({
          _tag: "SubscriptionError",
          event: "counter.counted",
          reason: { _tag: "NotServed" },
        });
        expect(streamed).toMatchObject({
          _tag: "SubscriptionError",
          event: "counter.counted",
          reason: {
            _tag: "Unsupported",
            feature: "deliveryMode",
            value: "push",
          },
        });
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

describe("an RPC watch over Effect's HTTP protocol", () => {
  it.effect(
    "reconnects after its response is cut and after a 503, resuming from its cursor, with the headers set around its stream",
    () =>
      Effect.gen(function* () {
        const log = makeMessages();

        const web = serve(
          rpcRoutes(
            ActionRpc.layer(ActionRpc.make([Posted]), log.implementation)
          ).pipe(Layer.provide(Event.layerMemory))
        );

        let answered = 0;
        const carried: boolean[] = [];

        const flaky = async (request: Request) => {
          answered += 1;
          const body = await request.clone().text();
          carried.push(body.includes("x-probe"));

          if (answered === 2) {
            return new Response("", { status: 503 });
          }

          if (answered === 3) {
            log.post("general", "after the cut");
          }

          const response = await web.handler(request);

          return answered === 1 ? cutAfterAnOccurrence(response) : response;
        };

        log.post("general", "before the cut");

        const watched = yield* Effect.gen(function* () {
          const client = yield* ActionRpc.client(ActionRpc.make([Posted]));

          const fiber = yield* client
            .watch(Posted, {}, { cursor: "0" })
            .pipe(
              Stream.updateService(
                RpcClient.CurrentHeaders,
                Headers.merge(Headers.fromInput({ "x-probe": "kept" }))
              ),
              Stream.take(2),
              Stream.runCollect,
              Effect.forkChild
            );

          yield* Effect.repeat(TestClock.adjust("1 second"), { times: 10 });

          return yield* Fiber.join(fiber);
        }).pipe(Effect.scoped, Effect.provide(clientTo(flaky)));

        expect(watched).toMatchObject([
          {
            _tag: "Occurrence",
            eventId: "m1",
            data: { text: "before the cut" },
          },
          {
            _tag: "Occurrence",
            eventId: "m2",
            data: { text: "after the cut" },
          },
        ]);
        expect(answered).toBe(3);
        expect(carried).toStrictEqual([true, true, true]);
      })
  );
});
