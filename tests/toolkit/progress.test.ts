import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";

import * as Action from "../../src/contract/Action.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";

const Import = Action.make("importAll", {
  description: "Import every item, reporting how many are done.",
  input: { count: Schema.Finite },
  success: { imported: Schema.Finite },
  progress: { imported: Schema.Finite, total: Schema.Finite },
  readOnly: false,
  caller: Action.Anyone,
});

describe("a tool of an action reporting progress", () => {
  it.effect(
    "streams each value as a tagged preliminary result, then the result",
    () =>
      Effect.gen(function* () {
        const binding = ActionToolkit.make(
          Action.implement(Import, ({ count }, { progress }) =>
            Effect.as(progress({ imported: count, total: count }), {
              imported: count,
            })
          )
        );

        const results = yield* Effect.gen(function* () {
          const tools = yield* binding.toolkit;

          return yield* Stream.runCollect(
            yield* tools.handle("importAll", { count: 2 })
          );
        }).pipe(Effect.provide(binding.layer));

        expect(results).toMatchObject([
          {
            result: { _tag: "Progress", value: { imported: 2, total: 2 } },
            encodedResult: {
              _tag: "Progress",
              value: { imported: 2, total: 2 },
            },
            isFailure: false,
            preliminary: true,
          },
          {
            result: { imported: 2 },
            encodedResult: { imported: 2 },
            isFailure: false,
            preliminary: false,
          },
        ]);
      })
  );
});
