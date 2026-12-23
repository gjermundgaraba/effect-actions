import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Option, Schema, Scope } from "effect";
import { KeyValueStore } from "effect/persistence";

import { WebhookSecret } from "../../src/contract/callback.js";
import type { Stored } from "../../src/webhook/stored.js";
import { makeWriteBehindStorage } from "../../src/webhook/stored.js";
import { secretOf, settled } from "../support/webhook.js";

const root = "effect-actions/webhook/";

const record: Stored = {
  url: new URL("https://hooks.example.com/alice"),
  event: "user.changed",
  input: {},
  identity: { id: "alice" },
  secret: Schema.decodeSync(WebhookSecret)(secretOf(1)),
  expiresAt: 60 * 60 * 1000,
  watermark: "3",
  health: { _tag: "Delivering", lastDeliveryAt: null, lastError: null },
};

it.effect(
  "writes what is marked as the layer closes, before its writer has run",
  () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const scope = yield* Scope.make();

      const storage = yield* makeWriteBehindStorage(store, root).pipe(
        Scope.provide(scope)
      );

      storage.mark("sub_alice", record);

      yield* Scope.close(scope, Exit.void);

      const reopened = yield* makeWriteBehindStorage(store, root);

      expect(reopened.ids).toStrictEqual(["sub_alice"]);
      expect(yield* reopened.get("sub_alice")).toStrictEqual(
        Option.some(record)
      );
    }).pipe(Effect.scoped, Effect.provide(KeyValueStore.layerMemory))
);

const key = `${root}sub_alice`;

interface Outage {
  down: boolean;
  writes: number;
  held: Deferred.Deferred<undefined> | undefined;
}

const failingWhileDown = (store: KeyValueStore.KeyValueStore) => {
  const state: Outage = { down: false, writes: 0, held: undefined };

  const write = <A>(
    written: Effect.Effect<A, KeyValueStore.KeyValueStoreError>,
    at: string
  ) =>
    Effect.suspend(() => {
      state.writes += 1;

      const failed = new KeyValueStore.KeyValueStoreError({
        message: "The store is down",
        method: "write",
        key: at,
      });

      return Effect.andThen(
        state.held === undefined ? Effect.void : Deferred.await(state.held),
        state.down ? Effect.fail(failed) : written
      );
    });

  return {
    state,
    store: KeyValueStore.make({
      get: store.get,
      getUint8Array: store.getUint8Array,
      set: (at, value) => write(store.set(at, value), at),
      remove: (at) => write(store.remove(at), at),
      clear: store.clear,
      size: store.size,
      keys: store.keys,
    }),
  };
};

it.effect("keeps a mark made as an earlier one of its id is written", () =>
  Effect.gen(function* () {
    const memory = yield* KeyValueStore.KeyValueStore;
    const { state, store } = failingWhileDown(memory);
    const scope = yield* Scope.make();

    const storage = yield* makeWriteBehindStorage(store, root).pipe(
      Scope.provide(scope)
    );

    const held = yield* Deferred.make<undefined>();

    state.held = held;
    storage.mark("sub_alice", record);

    yield* settled(() => state.writes === 1);

    storage.mark("sub_alice", undefined);
    state.held = undefined;

    yield* Deferred.succeed(held, undefined);
    yield* Scope.close(scope, Exit.void);

    const reopened = yield* makeWriteBehindStorage(memory, root);

    expect(reopened.ids).toStrictEqual([]);
    expect(yield* memory.has(key)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(KeyValueStore.layerMemory))
);
