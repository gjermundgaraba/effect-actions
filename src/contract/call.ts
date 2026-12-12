import { Array as Arr, Effect, Predicate, Schema, Stream } from "effect";

import type * as Action from "./Action.js";
import type { Codec, ErasedValue } from "./codec.js";
import { InvalidInput } from "./errors.js";
import type { CallOptions, ProgressArgs } from "./progress.js";

export type Call<A extends Action.Any, R> = {} extends A["input"]["Encoded"]
  ? (...input: [] | [input: A["input"]["Type"], ...ProgressArgs<A>]) => R
  : (input: A["input"]["Type"], ...options: ProgressArgs<A>) => R;

const isCallOptions = (options: ErasedValue): options is CallOptions<unknown> =>
  Predicate.hasProperty(options, "onProgress") &&
  Predicate.isFunction(options.onProgress);

export const onProgressOf = (
  args: readonly ErasedValue[]
): CallOptions<unknown>["onProgress"] => {
  const [, options] = args;

  return isCallOptions(options) ? options.onProgress : undefined;
};

export const inputParseOptions = {
  errors: "all",
  onExcessProperty: "error",
} as const;

export const decodeInput = <I extends Codec>(action: {
  readonly input: I;
}): ((encoded: ErasedValue) => Effect.Effect<I["Type"], InvalidInput>) => {
  const decode = Schema.decodeUnknownEffect(
    Schema.toCodecJson(action.input),
    inputParseOptions
  );

  return (encoded) =>
    Effect.mapError(decode(encoded), InvalidInput.fromSchemaError);
};

const inputOf = (
  action: Pick<Action.Any, "input">,
  args: readonly ErasedValue[]
): Effect.Effect<ErasedValue, Schema.SchemaError> =>
  Arr.match(args, {
    onEmpty: () => Schema.decodeEffect(Schema.toCodecJson(action.input))({}),
    onNonEmpty: ([input]) => Effect.succeed(input),
  });

export const jsonRoundTrip = <S extends Codec>(schema: S) => {
  const codec = Schema.toCodecJson(schema);
  const encode = Schema.encodeUnknownEffect(codec, { errors: "all" });

  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(codec), {
    errors: "all",
  });

  return (
    value: S["Type"]
  ): Effect.Effect<
    { readonly json: Schema.Json; readonly value: S["Type"] },
    Schema.SchemaError
  > =>
    Effect.flatMap(encode(value), (json) =>
      Effect.map(decode(JSON.stringify(json)), (received) => ({
        json,
        value: received,
      }))
    );
};

export const sentInput = (
  event: Pick<Action.Any, "input">,
  input: ErasedValue
): Effect.Effect<
  { readonly json: Schema.Json; readonly value: ErasedValue },
  InvalidInput
> =>
  inputOf(event, input === undefined ? [] : [input]).pipe(
    Effect.flatMap(jsonRoundTrip(event.input)),
    Effect.mapError(InvalidInput.fromSchemaError)
  );

export type ErasedMethod<R = never> = (
  ...input: readonly ErasedValue[]
) => Effect.Effect<ErasedValue, unknown, R>;

export type CheckedInput<S> = (
  action: Pick<Action.Any, "input">
) => (input: ErasedValue) => Effect.Effect<S, Schema.SchemaError>;

export const sendingJson: CheckedInput<Schema.Json> = (action) =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(action.input), {
    errors: "all",
  });

export const sendingValue: CheckedInput<ErasedValue> = (action) => {
  const encode = sendingJson(action);

  return (input) => Effect.as(encode(input), input);
};

export const checked = <S, R, A = ErasedValue>(
  action: Action.Any,
  check: CheckedInput<S>,
  send: (
    input: S,
    onProgress: CallOptions<unknown>["onProgress"]
  ) => Effect.Effect<A, unknown, R>
): ((...input: readonly ErasedValue[]) => Effect.Effect<A, unknown, R>) => {
  const encode = check(action);

  return (...args) =>
    inputOf(action, args).pipe(
      Effect.flatMap(encode),
      Effect.mapError(InvalidInput.fromSchemaError),
      Effect.flatMap((input) => send(input, onProgressOf(args)))
    );
};

export type ErasedStreamMethod<R = never> = (
  ...input: readonly ErasedValue[]
) => Stream.Stream<ErasedValue, unknown, R>;

export type CheckedMethod<R = never> = ErasedMethod<R> | ErasedStreamMethod<R>;

export const checkedStream = <S, R>(
  action: Action.Any,
  check: CheckedInput<S>,
  send: (
    input: S,
    onProgress: CallOptions<unknown>["onProgress"]
  ) => Stream.Stream<ErasedValue, unknown, R>
): ErasedStreamMethod<R> => {
  const method = checked(action, check, (input, onProgress) =>
    Effect.succeed(send(input, onProgress))
  );

  return (...args) => Stream.unwrap(method(...args));
};
