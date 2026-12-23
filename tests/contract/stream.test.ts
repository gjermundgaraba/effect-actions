import { describe, expect, it } from "@effect/vitest";
import {
  Arbitrary,
  Effect,
  Schema,
  SchemaTransformation,
  Stream,
} from "effect";

import * as Action from "../../src/contract/Action.js";
import { actors, CurrentActor } from "../support/app/authorization.js";
import { defectOf } from "../support/defect.js";

class LogGone extends Schema.TaggedError<
  LogGone,
  { readonly brand: unique symbol }
>()("LogGone", {
  at: Schema.Finite,
}) {}

const Trimmed = Schema.String.pipe(
  Schema.decodeTo(Schema.String, SchemaTransformation.trim())
);

const Line = Schema.Struct({
  n: Schema.Finite,
  text: Trimmed,
  at: Schema.Date,
});

const Tail = Action.make("tail", {
  description: "Follow lines, failing where the log is gone.",
  input: { lines: Schema.Array(Line), goneAt: Schema.optional(Schema.Finite) },
  success: Action.Stream(Line),
  error: LogGone,
  readOnly: true,
  caller: Action.Anyone,
});

const padded = (lines: ReadonlyArray<typeof Line.Type>) =>
  Stream.fromIterable(
    lines.map((line) => ({ ...line, text: ` ${line.text} ` }))
  );

const tails = Action.implement(Tail, ({ lines, goneAt }) =>
  goneAt === undefined
    ? padded(lines)
    : Stream.concat(
        padded(lines.slice(0, goneAt)),
        Stream.fail(new LogGone({ at: goneAt }))
      )
);

describe("an action answering a stream, in process", () => {
  it.effect.prop(
    "streams the generated elements its handler gives, as JSON carries them: text trimmed, -0 as 0",
    [Arbitrary.schema(Schema.Array(Line))],
    ([lines]) =>
      Effect.gen(function* () {
        const client = yield* Action.client(tails);

        const elements = yield* Stream.runCollect(client.tail({ lines }));

        expect(elements).toStrictEqual(
          lines.map((line) => ({
            ...line,
            n: line.n + 0,
            text: line.text.trim(),
          }))
        );
      }),
    { arbitrary: { runs: 100 } }
  );

  it.effect(
    "streams the elements before a declared failure, then fails with it",
    () =>
      Effect.gen(function* () {
        const client = yield* Action.client(tails);

        const lines = [0, 1, 2].map((n) => ({
          n,
          text: `line ${n}`,
          at: new Date(n),
        }));

        const seen: number[] = [];

        const failure = yield* Effect.flip(
          Stream.runForEach(client.tail({ lines, goneAt: 2 }), ({ n }) =>
            Effect.sync(() => seen.push(n))
          )
        );

        expect([seen, failure]).toStrictEqual([[0, 1], new LogGone({ at: 2 })]);
      })
  );

  it.effect(
    "makes an undeclared failure and an element breaking its schema defects",
    () =>
      Effect.gen(function* () {
        const undeclared = new Error("undeclared");

        const failing = yield* Action.client(
          // @ts-expect-error -- An undeclared failure, as a handler the types were bypassed for gives it.
          Action.implement(Tail, () => Stream.fail(undeclared))
        );

        const breaking = yield* Action.client(
          // @ts-expect-error -- An element breaking its schema, as a handler the types were bypassed for gives it.
          Action.implement(Tail, () => Stream.make({ n: "one" }))
        );

        expect(
          yield* defectOf(Stream.runDrain(failing.tail({ lines: [] })))
        ).toBe(undeclared);
        expect(
          yield* defectOf(Stream.runDrain(breaking.tail({ lines: [] })))
        ).toBeInstanceOf(Schema.SchemaError);
      })
  );

  it.effect(
    "runs the handler's stream in a scope its consumer's early end closes",
    () =>
      Effect.gen(function* () {
        const released: string[] = [];

        const Count = Action.make("count", {
          description: "Count forever.",
          success: Action.Stream(Schema.Finite),
          readOnly: true,
          caller: Action.Anyone,
        });

        const client = yield* Action.client(
          Action.implement(Count, () =>
            Stream.concat(
              Stream.fromEffect(
                Effect.as(
                  Effect.addFinalizer(() =>
                    Effect.sync(() => released.push("counter"))
                  ),
                  0
                )
              ),
              Stream.iterate(1, (n) => n + 1)
            )
          )
        );

        expect(
          yield* Stream.runCollect(Stream.take(client.count(), 3))
        ).toStrictEqual([0, 1, 2]);
        expect(released).toStrictEqual(["counter"]);
      })
  );

  it.effect(
    "refuses a protected stream before its handler runs, then streams as the caller",
    () =>
      Effect.gen(function* () {
        let started = 0;

        const Watched = Action.make("watched", {
          description: "Follow who is watching.",
          success: Action.Stream({ id: Schema.String }),
          readOnly: false,
          caller: CurrentActor,
        });

        const client = yield* Action.client(
          Action.implement(
            Watched,
            () => {
              started += 1;

              return Stream.fromEffect(
                Effect.map(CurrentActor, ({ id }) => ({ id }))
              );
            },
            {
              authorize: () =>
                Effect.flatMap(CurrentActor, ({ id }) =>
                  id === "alice"
                    ? Effect.void
                    : Effect.fail(new Action.Forbidden())
                ),
            }
          )
        );

        const refused = yield* Effect.flip(
          Stream.runDrain(client.watched()).pipe(
            Effect.provideService(CurrentActor, actors.reader)
          )
        );

        const streamed = yield* Stream.runCollect(client.watched()).pipe(
          Effect.provideService(CurrentActor, actors.alice)
        );

        expect([refused, started, streamed]).toStrictEqual([
          new Action.Forbidden(),
          1,
          [{ id: "alice" }],
        ]);
      })
  );
});
