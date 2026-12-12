import { Option, Schema, SchemaTransformation, Struct } from "effect";

import { Forbidden, Refusal } from "./errors.js";
import * as Event from "./Event.js";

export const eventCodes = {
  notFound: -32_023,
  forbidden: -32_024,
  unsupported: -32_026,
  callbackEndpoint: -32_027,
} as const;

interface SentError {
  readonly code: number;
  readonly message: string;
  readonly data?: Schema.Json | undefined;
}

type Reason = Event.SubscriptionError["reason"];

interface Sent<A extends Reason> {
  readonly code: number;
  readonly encode: (value: unknown) => Schema.Json;
  readonly decode: (input: unknown) => Option.Option<A>;
}

const wireReason = <A extends Reason>(
  code: number,
  schema: Schema.Codec<A, unknown>
): Sent<A> => ({
  code,
  encode: Schema.encodeUnknownSync(Schema.toCodecJson(schema)),
  decode: Schema.decodeUnknownOption(schema),
});

const sent = {
  NotSubscribed: wireReason(
    eventCodes.notFound,
    Schema.Struct({ kind: Schema.Literal("subscription") }).pipe(
      Schema.decodeTo(
        Schema.instanceOf(Event.NotSubscribed),
        SchemaTransformation.transform({
          decode: () => new Event.NotSubscribed(),
          encode: () => ({ kind: "subscription" as const }),
        })
      )
    )
  ),
  NotServed: wireReason(
    eventCodes.notFound,
    Schema.Struct({ kind: Schema.Literal("event") }).pipe(
      Schema.decodeTo(
        Schema.instanceOf(Event.NotServed),
        SchemaTransformation.transform({
          decode: () => new Event.NotServed(),
          encode: () => ({ kind: "event" as const }),
        })
      )
    )
  ),
  Unsupported: wireReason(
    eventCodes.unsupported,
    Schema.Struct(Struct.omit(Event.Unsupported.fields, ["_tag"])).pipe(
      Schema.decodeTo(
        Schema.instanceOf(Event.Unsupported),
        SchemaTransformation.transform({
          decode: (fields) => new Event.Unsupported(fields),
          encode: ({ feature, value }) => ({ feature, value }),
        })
      )
    )
  ),
  CallbackFailed: wireReason(
    eventCodes.callbackEndpoint,
    Schema.Struct({ reason: Event.CallbackCategory }).pipe(
      Schema.decodeTo(
        Schema.instanceOf(Event.CallbackFailed),
        SchemaTransformation.transform({
          decode: ({ reason }) =>
            new Event.CallbackFailed({ category: reason }),
          encode: ({ category }) => ({ reason: category }),
        })
      )
    )
  ),
} satisfies {
  readonly [T in Reason["_tag"]]: Sent<Extract<Reason, { readonly _tag: T }>>;
};

const encodeRefusal = Schema.encodeUnknownSync(Schema.toCodecJson(Refusal));

const decodeRefusal = Schema.decodeUnknownOption(Schema.toCodecJson(Refusal));

export const sentError = (
  error: Event.SubscriptionError | Refusal
): SentError => {
  if (Schema.is(Refusal)(error)) {
    return {
      code: eventCodes.forbidden,
      message: error.message,
      data: encodeRefusal(error),
    };
  }

  const entry = sent[error.reason._tag];

  return {
    code: entry.code,
    message: error.message,
    data: entry.encode(error.reason),
  };
};

export const refusalOf = (error: {
  readonly message: string;
  readonly data?: unknown;
}): Refusal =>
  Option.getOrElse(
    decodeRefusal(error.data),
    () => new Forbidden({ message: error.message })
  );

export const reasonOf = (
  name: string,
  error: {
    readonly code?: number | undefined;
    readonly message: string;
    readonly data?: unknown;
  }
): Event.SubscriptionError | Refusal | undefined => {
  if (error.code === eventCodes.forbidden) {
    return refusalOf(error);
  }

  for (const { code, decode } of Object.values(sent)) {
    const maybeReason: Option.Option<Reason> =
      code === error.code ? decode(error.data) : Option.none();

    if (Option.isSome(maybeReason)) {
      return Event.SubscriptionError.of(name, maybeReason.value);
    }
  }

  return undefined;
};
