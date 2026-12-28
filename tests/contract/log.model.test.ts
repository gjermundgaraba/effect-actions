import { expect, it } from "@effect/vitest";
import { Effect, Match, Schema } from "effect";
import { TestClock } from "effect/testing";

import { makeLogStore, memoryStorage } from "../../src/contract/log.js";

const maxAge = 1000;

const maxEvents = 4;

const Step = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600 }));

const Command = Schema.Union([
  Schema.TaggedStruct("Push", { after: Step }),
  Schema.TaggedStruct("Read", {
    after: Step,
    from: Schema.Union([
      Schema.Literals([
        "start",
        "foreign",
        "future",
        "negative",
        "extra",
        "word",
      ]),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
    ]),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
  }),
]);

const Commands = Schema.Array(Command).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(40)
);

const logOf = (bounds?: {
  readonly maxAge?: number;
  readonly maxEvents?: number;
}) =>
  Effect.gen(function* () {
    const log = makeLogStore<number>(memoryStorage(), bounds);
    const epoch = (yield* log.read(null, 1)).cursor.replace(/:0$/u, "");

    return { log, epoch, cursorAt: (seq: number) => `${epoch}:${seq}` };
  });

it.effect.prop(
  "reads, from any cursor, exactly the kept entries after it, and a gap where one after it is no longer kept or the cursor is not its own",
  { steps: Commands },
  ({ steps }) =>
    Effect.gen(function* () {
      const { log, epoch, cursorAt } = yield* logOf({ maxAge, maxEvents });
      const pushed: Array<{ readonly seq: number; readonly at: number }> = [];

      const minted: Array<{ readonly cursor: string; readonly seq: number }> =
        [];

      let now = 0;

      const isKept = (entry: { readonly seq: number; readonly at: number }) =>
        entry.seq > pushed.length - maxEvents && entry.at >= now - maxAge;

      for (const step of steps) {
        now += step.after;
        yield* TestClock.adjust(step.after);

        if (step._tag === "Push") {
          yield* log.append({ value: pushed.length + 1, key: undefined });
          pushed.push({ seq: pushed.length + 1, at: now });
          continue;
        }

        const { from, limit } = step;

        const resumed = Match.value(from).pipe(
          Match.when("start", () => ({ cursor: null, seq: pushed.length })),
          Match.when("foreign", () => ({
            cursor: "another:1",
            seq: undefined,
          })),
          Match.when("future", () => ({
            cursor: cursorAt(pushed.length + 1),
            seq: undefined,
          })),
          Match.when("negative", () => ({
            cursor: `${epoch}:-1`,
            seq: undefined,
          })),
          Match.when("extra", () => ({
            cursor: `${epoch}:1:2`,
            seq: undefined,
          })),
          Match.when("word", () => ({ cursor: `${epoch}:x`, seq: undefined })),
          Match.orElse((index) => minted[index % Math.max(minted.length, 1)])
        );

        if (resumed === undefined) {
          continue;
        }

        const read = yield* log.read(resumed.cursor, limit);
        const kept = pushed.filter(isKept);
        const { seq } = resumed;

        const truncated =
          resumed.cursor !== null &&
          (seq === undefined ||
            pushed.some((entry) => entry.seq > seq && !isKept(entry)));

        const pending =
          truncated || seq === undefined
            ? kept
            : kept.filter((entry) => entry.seq > seq);

        const resumedAt =
          truncated || seq === undefined
            ? (kept[0]?.seq ?? pushed.length + 1) - 1
            : seq;

        expect(read.truncated).toBe(truncated);
        expect(read.entries.map((entry) => entry.value?.value)).toStrictEqual(
          pending.slice(0, limit).map((entry) => entry.seq)
        );
        expect(read.hasMore).toBe(pending.length > limit);

        const reached = read.entries.at(-1)?.seq ?? resumedAt;

        expect(read.from).toBe(cursorAt(resumedAt));
        expect(read.cursor).toBe(cursorAt(reached));

        minted.push({ cursor: read.cursor, seq: reached });
      }
    }),
  { arbitrary: { runs: 500 } }
);
