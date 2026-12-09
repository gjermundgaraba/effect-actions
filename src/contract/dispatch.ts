import {
  Cause,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Predicate,
  References,
  Schema,
  Stream,
} from "effect";
import type { Tracer } from "effect";

import type * as Action from "./Action.js";
import { Anyone } from "./caller.js";
import type { Keyed } from "./caller.js";
import type { Codec } from "./codec.js";
import { projectedErrors } from "./declared.js";
import { Unauthenticated } from "./errors.js";
import type { Entry, ErasedAuthorize, ErasedValue } from "./implementation.js";
import { memoized } from "./memo.js";
import type { Memoized } from "./memo.js";
import { reportedTo, streamReportedTo } from "./progress.js";
import type { Reporting } from "./progress.js";
import { elementOf } from "./stream.js";

export type WrittenHandler<R> = {
  bivarianceHack(
    input: ErasedValue,
    reporting?: Reporting
  ):
    | Effect.Effect<ErasedValue, ErasedValue, R>
    | Stream.Stream<ErasedValue, ErasedValue, R>;
}["bivarianceHack"];

export type Handlers<R> = Readonly<Record<string, WrittenHandler<R>>>;

export type ErasedHandler<R> = (
  input: ErasedValue,
  reporting?: Reporting
) => Effect.Effect<ErasedValue, ErasedValue, R>;

export type Keeping = (
  handle: ErasedHandler<unknown>,
  keyed: Keyed | undefined
) => ErasedHandler<unknown>;

export type ErasedStreamHandler<R> = (
  input: ErasedValue,
  reporting?: Reporting
) => Stream.Stream<ErasedValue, ErasedValue, R>;

export type Dispatched = Data.TaggedEnum<{
  readonly Value: { readonly run: ErasedHandler<unknown> };
  readonly Progressed: {
    readonly success: Codec;
    readonly run: ErasedHandler<unknown>;
  };
  readonly Elements: {
    readonly element: Codec;
    readonly run: ErasedStreamHandler<unknown>;
  };
}>;

export const Dispatched = Data.taggedEnum<Dispatched>();

export const wholeOf: (dispatched: Dispatched) => ErasedHandler<unknown> =
  Dispatched.$match({
    Value: ({ run }) => run,
    Progressed: ({ run }) => run,
    Elements:
      ({ run }): ErasedHandler<unknown> =>
      (input, reporting) =>
        Stream.runCollect(run(input, reporting)),
  });

export type Bound = ReadonlyArray<readonly [Action.Any, Dispatched]>;

export type Written = ReadonlyArray<
  readonly [Action.Any, WrittenHandler<unknown>, Keeping?]
>;

const notAStream = new Error(
  "A handler answered otherwise than its action's success declares"
);

export const failuresThrough = (
  cause: Cause.Cause<ErasedValue>,
  check: (error: ErasedValue) => Effect.Effect<ErasedValue, Schema.SchemaError>
): Effect.Effect<Cause.Cause<ErasedValue>> =>
  Effect.map(
    Effect.forEach(cause.reasons, (reason) => {
      if (!Cause.isFailReason(reason)) {
        return Effect.succeed([reason]);
      }

      const trace = Context.makeUnsafe(reason.annotations);

      return Effect.match(check(reason.error), {
        onFailure: (rejected): ReadonlyArray<Cause.Reason<ErasedValue>> => [
          Cause.makeDieReason(reason.error).annotate(trace),
          Cause.makeDieReason(rejected).annotate(trace),
        ],
        onSuccess: (error) => [Cause.makeFailReason(error).annotate(trace)],
      });
    }),
    (reasons) => Cause.fromReasons(reasons.flat())
  );

const failsOnly = (cause: Cause.Cause<ErasedValue>): boolean =>
  cause.reasons.every(Cause.isFailReason);

const noteAnswer = (cause: Cause.Cause<ErasedValue>) => {
  const error: unknown = Option.getOrUndefined(Cause.findErrorOption(cause));

  return Effect.annotateCurrentSpan(
    "error.type",
    Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
      ? error._tag
      : "_OTHER"
  );
};

const withAnsweringSpan =
  (name: string, options: Tracer.SpanOptions) =>
  <A, R>(stream: Stream.Stream<A, ErasedValue, R>) =>
    Stream.suspend(() => {
      let answer: Cause.Cause<ErasedValue> | undefined;

      return stream.pipe(
        Stream.catchCause((cause) =>
          failsOnly(cause)
            ? Stream.fromEffectDrain(
                Effect.andThen(
                  noteAnswer(cause),
                  Effect.sync(() => {
                    answer = cause;
                  })
                )
              )
            : Stream.failCause(cause)
        ),
        Stream.withSpan(name, options),
        Stream.concat(
          Stream.suspend(() =>
            answer === undefined ? Stream.empty : Stream.failCause(answer)
          )
        )
      );
    });

const dispatch = (
  action: Action.Any,
  handle: WrittenHandler<unknown>,
  before: ErasedAuthorize<Action.Any>,
  keyed: Keyed | undefined,
  keeping: Keeping | undefined
): Dispatched => {
  const actionAttributes = {
    "action.name": action.name,
    "action.read_only": action.readOnly,
  };

  const authentication =
    action.caller === Anyone
      ? Effect.void
      : Effect.flatMap(Effect.serviceOption(action.caller), (actor) =>
          Option.isSome(actor)
            ? Effect.void
            : Effect.fail(new Unauthenticated())
        );

  const authorization =
    action.caller === Anyone
      ? Effect.void
      : Effect.suspend(() => before(action));

  const validate = Schema.decodeUnknownEffect(
    Schema.toType(Schema.Union(projectedErrors(action)))
  );

  const declaredOrDefect = (cause: Cause.Cause<ErasedValue>) =>
    Effect.flatMap(
      failuresThrough(cause, (error) => Effect.as(validate(error), error)),
      Effect.failCause
    );

  const admitted = Effect.andThen(authentication, authorization);

  const span = { attributes: actionAttributes };
  const trace = { captureStackTrace: false };

  const element = elementOf(action.success);

  if (element !== undefined) {
    const streamed = (answer: ReturnType<WrittenHandler<unknown>>) =>
      Stream.isStream(answer) ? Stream.scoped(answer) : Stream.die(notAStream);

    return Dispatched.Elements({
      element,
      run: (input, sink) =>
        Stream.unwrap(
          Effect.map(admitted, () =>
            streamReportedTo(action.progress, sink, (reporting) =>
              streamed(handle(input, reporting))
            )
          )
        ).pipe(
          Stream.catchCause((cause) =>
            Stream.fromEffect(declaredOrDefect(cause))
          ),
          Stream.updateService(
            References.CurrentLogAnnotations,
            (annotations) => ({
              ...annotations,
              ...actionAttributes,
            })
          ),
          withAnsweringSpan(action.name, { ...span, ...trace })
        ),
    });
  }

  const value: ErasedHandler<unknown> = (input, reporting) => {
    const answer = handle(input, reporting);

    return Stream.isStream(answer) ? Effect.die(notAStream) : answer;
  };

  const recorded = keeping === undefined ? value : keeping(value, keyed);

  const run: ErasedHandler<unknown> = (input, sink) =>
    Effect.suspend(() => {
      let answer: Cause.Cause<ErasedValue> | undefined;

      return Effect.scoped(
        admitted.pipe(
          Effect.andThen(
            Effect.suspend(() =>
              reportedTo(action.progress, sink, (reporting) =>
                recorded(input, reporting)
              )
            )
          ),
          Effect.catchCause(declaredOrDefect)
        )
      ).pipe(
        Effect.annotateLogs(actionAttributes),
        Effect.catchCauseIf(failsOnly, (cause) =>
          Effect.andThen(
            noteAnswer(cause),
            Effect.sync(() => {
              answer = cause;
            })
          )
        ),
        Effect.withSpan(action.name, span, trace),
        Effect.tap(() =>
          answer === undefined ? Effect.void : Effect.failCause(answer)
        )
      );
    });

  return action.progress === undefined
    ? Dispatched.Value({ run })
    : Dispatched.Progressed({ success: action.success, run });
};

export const actionEntries = (
  actions: readonly Action.Any[],
  handlers: Memoized<Written, unknown, unknown>,
  authorizer: Memoized<ErasedAuthorize<Action.Any>, unknown, unknown>
): readonly Entry[] =>
  actions.map((action) => {
    const isPublic = action.caller === Anyone;

    const serve = memoized(
      Effect.gen(function* () {
        const written = yield* handlers.key;

        const before: ErasedAuthorize<Action.Any> = isPublic
          ? () => Effect.void
          : yield* authorizer.key;

        const [, handle, keeping] = yield* Effect.fromNullishOr(
          written.find(([held]) => held === action)
        );

        return (keyed: Keyed | undefined) =>
          dispatch(action, handle, before, keyed, keeping);
      })
    );

    return {
      _tag: "Action",
      contract: action,
      serve: {
        key: serve.key,
        layer: Layer.provide(
          serve.layer,
          isPublic
            ? handlers.layer
            : Layer.merge(handlers.layer, authorizer.layer)
        ),
      },
    } as const;
  });
