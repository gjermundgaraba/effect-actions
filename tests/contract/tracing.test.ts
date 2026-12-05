import { assert, describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Effect,
  Exit,
  Logger,
  References,
  Schema,
  Tracer,
} from "effect";

import * as Action from "../../src/contract/Action.js";
import { actors, CurrentActor } from "../support/app/authorization.js";
import { recordSpans } from "../support/tracing.js";

const Public = Action.make("public", {
  description: "Public action",
  readOnly: true,
  caller: Action.Anyone,
});

const Guarded = Action.make("guarded", {
  description: "Protected action",
  readOnly: false,
  caller: CurrentActor,
});

class NoteMissing extends Schema.TaggedError<
  NoteMissing,
  { readonly brand: unique symbol }
>()("NoteMissing", {
  id: Schema.String,
}) {}

const ReadNote = Action.make("readNote", {
  description: "Read a note that may be missing",
  input: { id: Schema.String },
  readOnly: true,
  caller: Action.Anyone,
  error: NoteMissing,
});

const answered = (span: Tracer.Span | undefined, errorType: string) => {
  assert(span?.status._tag === "Ended");
  expect(Exit.isSuccess(span.status.exit)).toBe(true);
  expect(span.attributes.get("error.type")).toBe(errorType);
};

describe("the action span", () => {
  it.effect(
    "ends without failing on a declared error, naming it in error.type, while the caller still gets it",
    () => {
      const { named, tracer } = recordSpans();

      return Effect.gen(function* () {
        const client = yield* Action.client(
          Action.implement(ReadNote, ({ id }) =>
            Effect.fail(new NoteMissing({ id }))
          )
        );

        const exit = yield* Effect.exit(client.readNote({ id: "n-7" }));

        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toStrictEqual(
          new NoteMissing({ id: "n-7" })
        );
        answered(named("readNote"), "NoteMissing");
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
    }
  );

  it("ends the action span as an answer when the caller's identity is absent", async () => {
    const { named, tracer } = recordSpans();

    const call = Effect.gen(function* () {
      const client = yield* Action.client(
        Action.implement(Guarded, () => Effect.void, {
          authorize: Action.allowAll,
        })
      );

      return yield* client.guarded();
    }).pipe(Effect.scoped, Effect.provideService(Tracer.Tracer, tracer));

    // @ts-expect-error -- Deliberately omit the required identity to exercise the dispatch check.
    const exit = await Effect.runPromiseExit(call);

    assert(Exit.isFailure(exit));
    expect(Cause.squash(exit.cause)).toBeInstanceOf(Action.Unauthenticated);
    answered(named("guarded"), "Unauthenticated");
  });

  it.effect(
    "ends the action span as an answer on an authorization refusal",
    () => {
      const { named, tracer } = recordSpans();
      const refusal = new Action.Forbidden();

      return Effect.gen(function* () {
        const client = yield* Action.client(
          Action.implement(Guarded, () => Effect.void, {
            authorize: () => Effect.fail(refusal),
          })
        );

        const exit = yield* Effect.exit(
          client
            .guarded()
            .pipe(Effect.provideService(CurrentActor, actors.alice))
        );

        assert(Exit.isFailure(exit));
        expect(Cause.squash(exit.cause)).toStrictEqual(refusal);
        answered(named("guarded"), "Forbidden");
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
    }
  );

  it.effect(
    "records a synchronous authorizer throw as a defect in the action span",
    () => {
      const { named, tracer } = recordSpans();
      const failure = new Error("authorize failed");

      return Effect.gen(function* () {
        const client = yield* Action.client(
          Action.implement(Guarded, () => Effect.void, {
            authorize: () => {
              throw failure;
            },
          })
        );

        const exit = yield* Effect.exit(
          client
            .guarded()
            .pipe(Effect.provideService(CurrentActor, actors.alice))
        );

        assert(Exit.isFailure(exit));
        assert(Cause.hasDies(exit.cause));
        expect(Cause.squash(exit.cause)).toBe(failure);
        expect(named("guarded")?.status).toMatchObject({
          _tag: "Ended",
          exit,
        });
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
    }
  );

  it.effect(
    "records a synchronous handler throw as a defect in the action span",
    () => {
      const { named, tracer } = recordSpans();
      const failure = new Error("handler failed");

      return Effect.gen(function* () {
        const client = yield* Action.client(
          Action.implement(Public, () => {
            throw failure;
          })
        );

        const exit = yield* Effect.exit(client.public());

        assert(Exit.isFailure(exit));
        assert(Cause.hasDies(exit.cause));
        expect(Cause.squash(exit.cause)).toBe(failure);
        expect(named("public")?.status).toMatchObject({
          _tag: "Ended",
          exit,
        });
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
    }
  );

  it.effect(
    "records the dispatch exit after validating the declared error",
    () => {
      const { named, tracer } = recordSpans();
      const Limited = Schema.TaggedStruct("Limited", { value: Schema.Finite });

      const Refuse = Action.make("refuse", {
        description: "Refuse with an invalid declared error",
        readOnly: true,
        caller: Action.Anyone,
        error: Limited,
      });

      return Effect.gen(function* () {
        const client = yield* Action.client(
          Action.implement(Refuse, () =>
            Effect.fail(
              Limited.make({ value: Infinity }, { disableChecks: true })
            )
          )
        );

        const exit = yield* Effect.exit(client.refuse());

        expect(Exit.hasDies(exit)).toBe(true);
        const status = named("refuse")?.status;
        assert(status?._tag === "Ended");
        expect(status.exit).toStrictEqual(exit);
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
    }
  );

  it.effect(
    "keeps the action span open and its log annotations available during cleanup",
    () => {
      const { named, tracer } = recordSpans();

      const logs: Array<{
        message: unknown;
        annotations: (typeof References.CurrentLogAnnotations)["Service"];
      }> = [];

      const logger = Logger.make(({ message, fiber }) => {
        logs.push({
          message,
          annotations: fiber.getRef(References.CurrentLogAnnotations),
        });
      });

      return Effect.gen(function* () {
        const client = yield* Action.client(
          Action.implement(Public, () =>
            Effect.addFinalizer(() =>
              Effect.gen(function* () {
                const span = yield* Effect.orDie(Effect.currentSpan);
                expect(span.name).toBe("public");
                expect(span.status._tag).toBe("Started");
                yield* Effect.log("cleanup ran");
              })
            )
          )
        );

        yield* client.public();

        expect(logs).toContainEqual({
          message: ["cleanup ran"],
          annotations: { "action.name": "public", "action.read_only": true },
        });
        expect(named("public")?.status).toMatchObject({
          _tag: "Ended",
          exit: Exit.void,
        });
      }).pipe(
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.provideService(Logger.CurrentLoggers, new Set([logger]))
      );
    }
  );

  it.effect("records a cleanup defect in the action span's exit", () => {
    const { named, tracer } = recordSpans();
    const failure = new Error("cleanup failed");

    return Effect.gen(function* () {
      const client = yield* Action.client(
        Action.implement(Public, () =>
          Effect.addFinalizer(() => Effect.die(failure))
        )
      );

      const exit = yield* Effect.exit(client.public());

      assert(Exit.isFailure(exit));
      assert(Cause.hasDies(exit.cause));
      expect(Cause.squash(exit.cause)).toBe(failure);
      expect(named("public")?.status).toMatchObject({
        _tag: "Ended",
        exit,
      });
    }).pipe(Effect.provideService(Tracer.Tracer, tracer));
  });
});
