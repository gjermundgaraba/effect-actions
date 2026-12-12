import { Array, Effect, Order, Predicate, Schema } from "effect";

import type { Codec, ErasedValue } from "./codec.js";

export const canonical = (value: ErasedValue): string =>
  JSON.stringify(value, (_key, nested: ErasedValue) =>
    Predicate.isObject(nested) && !Array.isArray(nested)
      ? Object.fromEntries(
          Array.sortWith(Object.entries(nested), ([key]) => key, Order.String)
        )
      : nested
  );

export const canonicalInput = (
  schema: Codec,
  input: ErasedValue
): Effect.Effect<string> =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(input).pipe(
    Effect.orDie,
    Effect.map(canonical)
  );
