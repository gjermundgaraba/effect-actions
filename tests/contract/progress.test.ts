import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import * as Action from "../../src/contract/Action.js";

const Import = Action.make("importAll", {
  description: "Import every item, reporting how many are done.",
  input: { count: Schema.Finite },
  success: { imported: Schema.Finite },
  progress: { done: Schema.Finite, total: Schema.Finite },
  readOnly: false,
  caller: Action.Anyone,
});

const imports = Action.implement(Import, ({ count }, { progress }) =>
  Effect.as(
    Effect.forEach(
      Array.from({ length: count }, (_, index) => index + 1),
      (done) => progress({ done, total: count })
    ),
    { imported: count }
  )
);

describe("an action reporting progress, in process", () => {
  it.effect("hands each value to onProgress, in order, before it answers", () =>
    Effect.gen(function* () {
      const client = yield* Action.client(imports);
      const seen: number[] = [];

      const answer = yield* client.importAll(
        { count: 3 },
        { onProgress: ({ done }) => Effect.sync(() => seen.push(done)) }
      );

      expect([seen, answer]).toStrictEqual([[1, 2, 3], { imported: 3 }]);
    })
  );
});
