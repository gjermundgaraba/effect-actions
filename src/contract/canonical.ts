import { Effect, Predicate, Schema } from "effect";

import type { Codec, ErasedValue } from "./codec.js";

export const canonical = (value: ErasedValue): string =>
  JSON.stringify(value, (_key, nested: ErasedValue) =>
    Predicate.isObject(nested) && !globalThis.Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested).toSorted(([a], [b]) => (a < b ? -1 : 1))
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
