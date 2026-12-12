import { Array, Effect, pipe } from "effect";
import { Mac } from "effect/crypto";
import { Base64, Hex } from "effect/encoding";

import { sha256Hex } from "../contract/digest.js";

const encoder = new TextEncoder();

const hmac = (key: Uint8Array, content: string) =>
  Effect.promise(async () => {
    const imported = await crypto.subtle.importKey(
      "raw",
      Uint8Array.from(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    return new Uint8Array(
      await crypto.subtle.sign("HMAC", imported, encoder.encode(content))
    );
  });

export interface Envelope {
  readonly webhookId: string;
  readonly body: string;
}

export const standardWebhooksSignature = (
  keys: readonly Uint8Array[],
  { webhookId, timestamp, body }: Envelope & { readonly timestamp: number }
): Effect.Effect<string> =>
  Effect.map(
    Effect.forEach(keys, (key) =>
      hmac(key, `${webhookId}.${timestamp}.${body}`)
    ),
    (signed) =>
      pipe(
        signed,
        Array.map((bytes) => `v1,${Base64.encode(bytes)}`),
        Array.join(" ")
      )
  );

export const subscriptionId = (key: string): Effect.Effect<string> =>
  Effect.map(sha256Hex(key), (hex) => `sub_${hex.slice(0, 32)}`);

export const randomToken: Effect.Effect<string> = Effect.sync(() =>
  Hex.encode(crypto.getRandomValues(new Uint8Array(16)))
);

export const constantTimeEqual = (a: string, b: string): boolean =>
  Mac.timingSafeEqual(encoder.encode(a), encoder.encode(b));
