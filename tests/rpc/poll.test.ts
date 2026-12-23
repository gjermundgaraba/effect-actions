import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Schema, Stream } from "effect";
import { TestRunner } from "effect/cluster";
import type { Headers } from "effect/http";
import { RpcServer } from "effect/rpc";

import * as Event from "../../src/contract/Event.js";
import * as ActionEntity from "../../src/entity/ActionEntity.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import { makeMessages, Posted, texts } from "../support/events.js";
import { overHttp, unaryOf } from "../support/rpc.js";

const Board = ActionEntity.make("Board", [Posted], {
  key: () => "board",
});

const rpcs = ActionEntity.bindingRpcs(Board);

const decodePoll = Schema.decodeUnknownSync(ActionRpc.Poll);

const postedPoll = ActionRpc.pollTag(Posted.name);

interface Forwarded {
  readonly tag: string;
  readonly cursor?: string | null;
  readonly watch?: string | undefined;
}

type Answer = (
  tag: string,
  payload: Schema.Json,
  headers: Headers.Headers
) => Effect.Effect<Schema.Json>;

const servingWith = <R>(
  forwarded: Forwarded[],
  answer: Effect.Effect<Answer, never, R>
) =>
  RpcServer.layer(rpcs).pipe(
    Layer.provide(
      rpcs.toLayer(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        Effect.map(answer, (answered) =>
          Object.fromEntries(
            [...rpcs.requests.keys()].map(
              (tag) =>
                [
                  tag,
                  (
                    payload: Schema.Json,
                    { headers }: { readonly headers: Headers.Headers }
                  ) =>
                    Effect.suspend(() => {
                      forwarded.push(
                        tag === postedPoll
                          ? { tag, ...decodePoll(payload) }
                          : { tag }
                      );

                      return answered(tag, payload, headers);
                    }),
                ] as const
            )
          )
        ) as never
      )
    )
  );

const signedOut = ActionRpc.make([Posted]);

describe("ActionRpc.client's watch through polls", () => {
  it.live(
    "falls back, with no mode, to the polls of a server serving no stream rpc, as an entity, and sends nothing as it ends",
    () =>
      Effect.gen(function* () {
        const log = makeMessages();
        const forwarded: Forwarded[] = [];

        const toTheEntity = Effect.map(
          Board.client,
          (clientFor): Answer =>
            (tag, payload, headers) =>
              Effect.orDie(
                unaryOf(clientFor("board")[tag]?.(payload, { headers }), tag)
              )
        );

        const received = yield* Effect.gen(function* () {
          const client = yield* ActionRpc.client(signedOut);

          const watching = yield* client
            .watch(Posted, {}, { cursor: "0" })
            .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

          yield* Effect.sleep("50 millis");
          log.post("general", "one");
          log.post("general", "two");

          return yield* Fiber.join(watching);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            overHttp(servingWith(forwarded, toTheEntity)).pipe(
              Layer.provideMerge(
                ActionEntity.layer(Board, [log.implementation]).pipe(
                  Layer.provide(Event.layerMemory),
                  Layer.provideMerge(TestRunner.layer)
                )
              )
            )
          )
        );

        expect(texts(received)).toStrictEqual(["one", "two"]);
        expect(forwarded[0]).toMatchObject({ tag: postedPoll, cursor: "0" });
        expect(forwarded.map(({ tag }) => tag)).not.toContain(
          `${Posted.name}/release`
        );
      }),
    { timeout: 10_000 }
  );

  it.effect(
    "follows an event through the polls ActionRpc.layer serves beside its stream, with mode poll",
    () =>
      Effect.gen(function* () {
        const log = makeMessages();

        log.post("general", "one");
        log.post("general", "two");

        const received = yield* Effect.gen(function* () {
          const client = yield* ActionRpc.client(signedOut);

          return yield* client
            .watch(Posted, {}, { cursor: "0", mode: "poll" })
            .pipe(Stream.take(2), Stream.runCollect);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            overHttp(
              ActionRpc.layer(signedOut, [log.implementation]).pipe(
                Layer.provide(Event.layerMemory)
              )
            )
          )
        );

        expect(texts(received)).toStrictEqual(["one", "two"]);
      })
  );
});
