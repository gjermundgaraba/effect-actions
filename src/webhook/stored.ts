import {
  Cause,
  Duration,
  Effect,
  Option,
  Queue,
  Schema,
  Semaphore,
} from "effect";
import type { Scope } from "effect";
import { KeyValueStore } from "effect/persistence";

import { CallbackUrl, WebhookSecret } from "../contract/callback.js";
import { reported } from "../contract/reported.js";
import { Health } from "./health.js";

export const Stored = Schema.Struct({
  url: CallbackUrl,
  event: Schema.String,
  input: Schema.Json,
  identity: Schema.Json,
  secret: WebhookSecret,
  expiresAt: Schema.Finite,
  watermark: Schema.NullOr(Schema.String),
  health: Health,
});

export type Stored = typeof Stored.Type;

export interface Storage {
  readonly ids: readonly string[];
  readonly mark: (id: string, record: Stored | undefined) => void;
  readonly has: (
    id: string
  ) => Effect.Effect<boolean, KeyValueStore.KeyValueStoreError>;
  readonly get: (
    id: string
  ) => Effect.Effect<
    Option.Option<Stored>,
    KeyValueStore.KeyValueStoreError | Schema.SchemaError
  >;
}

export const storePrefix = "effect-actions/webhook/";

export const entityStorePrefix = (entityType: string, entityId: string) =>
  `effect-actions/entity-webhook/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}/`;

const flushTimeout = Duration.seconds(5);

class UnfinishedWrites extends Schema.TaggedError<
  UnfinishedWrites,
  { readonly brand: unique symbol }
>()("UnfinishedWrites", {
  ids: Schema.Array(Schema.String),
  message: Schema.String,
}) {
  static of(ids: readonly string[]): UnfinishedWrites {
    return new UnfinishedWrites({
      ids,
      message: `Webhook.layer closed with subscriptions ${ids.join(", ")} unwritten after ${Duration.format(flushTimeout)}: the store keeps each one's last write`,
    });
  }
}

export const makeWriteBehindStorage = (
  store: KeyValueStore.KeyValueStore,
  prefix = storePrefix
): Effect.Effect<Storage, never, Scope.Scope> =>
  Effect.gen(function* () {
    const records = KeyValueStore.toSchemaStore(
      KeyValueStore.prefix(store, prefix),
      Stored
    );

    const ids = yield* Effect.orDie(records.keys);
    const pending = new Map<string, Stored | undefined>();
    const marked = yield* Queue.sliding<undefined>(1);
    const writing = Semaphore.makeUnsafe(1);

    const written = (id: string, record: Stored | undefined) =>
      record === undefined ? records.remove(id) : records.set(id, record);

    const clearedUnlessRemarked = (id: string, record: Stored | undefined) =>
      Effect.sync(() => {
        if (pending.get(id) === record) {
          pending.delete(id);
        }
      });

    const flushed = writing.withPermits(1)(
      Effect.suspend(() =>
        Effect.forEach(
          [...pending],
          ([id, record]) =>
            written(id, record).pipe(
              Effect.andThen(clearedUnlessRemarked(id, record)),
              Effect.catchCause(reported)
            ),
          { discard: true }
        )
      )
    );

    yield* Effect.forkScoped(
      Effect.forever(Effect.andThen(Queue.take(marked), flushed))
    );
    yield* Effect.addFinalizer(() =>
      Effect.timeoutOrElse(flushed, {
        duration: flushTimeout,
        orElse: () =>
          reported(Cause.fail(UnfinishedWrites.of([...pending.keys()]))),
      })
    );

    return {
      ids,
      mark: (id, record) => {
        pending.set(id, record);
        Queue.offerUnsafe(marked, undefined);
      },
      has: (id) =>
        pending.has(id)
          ? Effect.succeed(pending.get(id) !== undefined)
          : records.has(id),
      get: (id) =>
        pending.has(id)
          ? Effect.succeed(Option.fromUndefinedOr(pending.get(id)))
          : records.get(id),
    };
  });
