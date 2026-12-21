import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  ErrorReporter,
  Exit,
  Layer,
  Schema,
  Stream,
} from "effect";
import type { RpcMessage } from "effect/rpc";
import { RpcSerialization } from "effect/rpc";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import { verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { Count, countsReleasing } from "../support/app/count.js";
import { recorder } from "../support/reporter.js";
import { overHttp, signedInAs } from "../support/rpc.js";
import { inMemoryValuesProtocolTo } from "../support/values.js";

class LogGone extends Schema.TaggedError<
  LogGone,
  { readonly brand: unique symbol }
>()("LogGone", {
  at: Schema.Finite,
}) {}

const Tail = Action.make("tail", {
  description: "Follow a log, line by line.",
  input: {
    count: Schema.Finite,
    halt: Schema.optional(Schema.Literals(["defect", "unencodable"])),
  },
  success: Action.Stream({ n: Schema.Finite }),
  error: LogGone,
  readOnly: true,
  caller: Action.Anyone,
});

const Build = Action.make("build", {
  description: "Stream a build's lines as the caller, reporting its step.",
  input: { steps: Schema.Finite },
  success: Action.Stream({ line: Schema.String }),
  progress: { step: Schema.Finite },
  readOnly: false,
  caller: CurrentActor,
});

const Login = Authentication.make("rpc-stream.Login", CurrentActor);

const lines = (count: number) =>
  Stream.map(Stream.range(1, count), (n) => ({ n }));

const tails = Action.implement(Tail, ({ count, halt }) => {
  if (halt === "defect") {
    return Stream.concat(
      lines(count),
      Stream.die(new Error("the log's secret detail"))
    );
  }

  if (halt === "unencodable") {
    return Stream.concat(lines(count), Stream.make({ n: Number.NaN }));
  }

  return lines(count);
});

const builds = Action.implement(
  Build,
  ({ steps }, { progress }) =>
    Stream.mapEffect(Stream.range(1, steps), (step) =>
      Effect.flatMap(CurrentActor, ({ id }) =>
        Effect.as(progress({ step }), { line: `${id}: step ${step}` })
      )
    ),
  { authorize: () => Effect.void }
);

const Rpc = ActionRpc.make([Tail, Build], { authentication: Login });

const server = (reported: string[] = []) =>
  ActionRpc.layer(Rpc, [tails, builds]).pipe(
    Layer.provide(Authentication.layer(Login, verify)),
    Layer.provide(ErrorReporter.layer([recorder(reported)]))
  );

const served = (reported: string[] = []) => overHttp(server(reported));

const Counting = ActionRpc.make([Count]);

describe("RPC element streams", () => {
  const singles = Array.from({ length: 10 }, () => 1);

  it.effect.each([
    [
      "acknowledged JSON",
      { acknowledges: true, codecFor: RpcSerialization.json.codecFor },
      [8, 1, 1],
    ],
    [
      "unacknowledged JSON",
      { codecFor: RpcSerialization.json.codecFor },
      singles,
    ],
    ["acknowledged values", { acknowledges: true }, singles],
  ] as const)(
    "sends ready values in the expected chunks for %s, keeping large values separate",
    ([, protocol, chunks]) =>
      Effect.gen(function* () {
        const sent: RpcMessage.FromServerEncoded[] = [];

        const Text = Action.make("text", {
          caller: Action.Anyone,
          description: "Stream text.",
          success: Action.Stream(Schema.String),
          readOnly: true,
        });

        const binding = ActionRpc.make([Text]);
        const large = "界".repeat(45_000);

        const values = [
          ...Array.from({ length: 8 }, (_, i) => String(i)),
          large,
          large,
        ];

        const text = Action.implement(Text, () =>
          Stream.fromIterable(values, { chunkSize: 1 })
        );

        const received = yield* Effect.flatMap(
          ActionRpc.client(binding),
          (client) => Stream.runCollect(client.text())
        ).pipe(
          Effect.scoped,
          Effect.provide(
            inMemoryValuesProtocolTo(ActionRpc.layer(binding, text), {
              sent,
              ...protocol,
            })
          )
        );

        expect(received).toStrictEqual(values);
        expect(
          sent.flatMap((frame) =>
            frame._tag === "Chunk" ? [frame.values.length] : []
          )
        ).toStrictEqual(chunks);
      })
  );

  it.effect("streams the elements, none for an empty stream", () =>
    Effect.gen(function* () {
      const client = yield* ActionRpc.client(Rpc);

      expect(yield* Stream.runCollect(client.tail({ count: 3 }))).toStrictEqual(
        [{ n: 1 }, { n: 2 }, { n: 3 }]
      );
      expect(yield* Stream.runCollect(client.tail({ count: 0 }))).toStrictEqual(
        []
      );
    }).pipe(Effect.scoped, Effect.provide(served()))
  );

  it.effect.each([
    ["schema-binary", overHttp(server(), RpcSerialization.layerSchemaBinary())],
    ["a protocol passing values", inMemoryValuesProtocolTo(server())],
  ] as const)(
    "streams the elements and their progress under %s",
    ([, protocol]) =>
      Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);
        const reported: number[] = [];

        const tailed = yield* Stream.runCollect(client.tail({ count: 2 }));

        const built = yield* Stream.runCollect(
          client.build(
            { steps: 2 },
            { onProgress: ({ step }) => Effect.sync(() => reported.push(step)) }
          )
        ).pipe(signedInAs("alice"));

        expect([tailed, built, reported]).toStrictEqual([
          [{ n: 1 }, { n: 2 }],
          [{ line: "alice: step 1" }, { line: "alice: step 2" }],
          [1, 2],
        ]);
      }).pipe(Effect.scoped, Effect.provide(protocol))
  );

  it.effect(
    "ends a stream whose handler dies, or whose element does not encode, as Internal server error, reported",
    () => {
      const reported: string[] = [];

      return Effect.gen(function* () {
        const client = yield* ActionRpc.client(Rpc);

        const died = yield* Effect.exit(
          Stream.runDrain(client.tail({ count: 1, halt: "defect" }))
        );

        const unencodable = yield* Effect.exit(
          Stream.runDrain(client.tail({ count: 1, halt: "unencodable" }))
        );

        for (const exit of [died, unencodable]) {
          expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
            "Internal server error"
          );
        }

        expect(Exit.isFailure(died) && Cause.pretty(died.cause)).not.toContain(
          "secret detail"
        );
        expect(reported).toStrictEqual([
          expect.stringContaining("the log's secret detail"),
          expect.stringContaining("Expected a finite number"),
        ]);
      }).pipe(Effect.scoped, Effect.provide(served(reported)));
    }
  );

  it.effect("closes the handler's stream once the caller stops reading", () =>
    Effect.gen(function* () {
      const released = yield* Deferred.make<undefined>();

      const counted = yield* Effect.gen(function* () {
        const client = yield* ActionRpc.client(Counting);

        return yield* Stream.runCollect(Stream.take(client.count(), 3));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          overHttp(ActionRpc.layer(Counting, countsReleasing(released)))
        )
      );

      yield* Deferred.await(released);

      expect(counted).toStrictEqual([0, 1, 2]);
    })
  );
});
