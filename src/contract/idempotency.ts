import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";

import type * as Action from "./Action.js";
import { Anyone, principalOf } from "./caller.js";
import { canonicalInput } from "./canonical.js";
import type { ErasedValue } from "./codec.js";
import { projectedErrors } from "./declared.js";
import { sha256Hex } from "./digest.js";
import type { Keeping } from "./dispatch.js";
import { InvalidInput } from "./errors.js";
import { declaredStatus, isTransientStatus } from "./status.js";

export const Kept = Schema.Struct({
  input: Schema.String,
  outcome: Schema.String,
  at: Schema.Finite,
});

export type Kept = typeof Kept.Type;

export const keptFor = 24 * 60 * 60 * 1000;

/**
 * Where the answers of calls given an idempotency key are kept, by the action's name and a
 * SHA-256 digest in hex of the key and its caller's principal, `<action>/<digest>`, for 24 hours
 * at least: what an implementation of an action naming `idempotencyKey` requires at startup.
 * `layerIdempotency` keeps them in memory, and `Stored.layerIdempotency` in a table of the
 * `SqlClient` it is built with, such as a cluster entity's own SQLite.
 *
 * **Gotchas**
 *
 * - Provide one per server, around the surfaces: an implementation built in another layer graph keeps its own.
 * - A server waits for a repeat's first call itself, in memory: two servers sharing a store run a call each, the later answer kept.
 * - An answer is kept only after its handler returns: a crash between the handler's write and the kept answer lets a repeat run the handler again, so make the write itself idempotent where that matters, such as by a unique key on the idempotency key.
 */
export class Idempotency extends Context.Service<
  Idempotency,
  {
    /** What was kept under `id`, or `undefined`; one kept longer than 24 hours may be either. */
    readonly get: (id: string) => Effect.Effect<Kept | undefined>;
    /** Keeps `kept` under `id`, replacing what was. */
    readonly set: (id: string, kept: Kept) => Effect.Effect<void>;
  }
>()("effect-actions/Action/Idempotency") {}

/**
 * In-memory `Idempotency` for one server. A write evicts answers at least 24 hours old.
 * Stopping the server discards all answers.
 */
export const layerIdempotency: Layer.Layer<Idempotency> = Layer.sync(
  Idempotency
)(() => {
  const held = new Map<string, Kept>();

  return Idempotency.of({
    get: (id) => Effect.sync(() => held.get(id)),
    set: (id, kept) =>
      Effect.sync(() => {
        held.delete(id);
        held.set(id, kept);

        for (const [oldest, { at }] of held) {
          if (at > kept.at - keptFor) {
            break;
          }

          held.delete(oldest);
        }
      }),
  });
});

const hasPrincipal = (
  caller: Exclude<Action.Any["caller"], typeof Anyone>
): caller is typeof caller & Action.Principal<unknown> =>
  Predicate.hasProperty(caller, "principal") &&
  Predicate.isFunction(caller.principal);

export const keepingAnswers = (
  action: Action.Any,
  field: string,
  store: Idempotency["Service"]
): Keeping => {
  const { caller } = action;

  if (caller !== Anyone && !hasPrincipal(caller)) {
    throw new Error(
      `Action "${action.name}" has an idempotencyKey. Define static principal on its caller service.`
    );
  }

  const principal = principalOf(action, caller === Anyone ? undefined : caller);

  const Outcome = Schema.fromJsonString(
    Schema.toCodecJson(
      Schema.Exit(
        action.success,
        Schema.Union(projectedErrors(action)),
        Schema.Never
      )
    )
  );

  const encodeOutcome = Schema.encodeUnknownEffect(Outcome);
  const decodeOutcome = Schema.decodeUnknownOption(Outcome);

  const isTransientFailure = Schema.is(
    Schema.Union(
      projectedErrors(action).filter((error) =>
        isTransientStatus(declaredStatus(error))
      )
    )
  );

  const running = new Map<string, Deferred.Deferred<undefined>>();

  const run = (
    id: string,
    key: string,
    digest: string,
    answer: Effect.Effect<ErasedValue, ErasedValue, unknown>
  ): Effect.Effect<ErasedValue, ErasedValue, unknown> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const first = running.get(id);

        if (first !== undefined) {
          return yield* Deferred.await(first).pipe(
            Effect.withSpan("Idempotency.wait", {
              attributes: { "action.name": action.name },
            }),
            Effect.andThen(run(id, key, digest, answer)),
            restore
          );
        }

        const claim = Deferred.makeUnsafe<undefined>();

        running.set(id, claim);

        const release = Effect.andThen(
          Effect.sync(() => running.delete(id)),
          Deferred.succeed(claim, undefined)
        );

        return yield* Effect.gen(function* () {
          const kept = yield* store.get(id);

          if (kept !== undefined && kept.input !== digest) {
            return yield* new InvalidInput({
              message: `The idempotency key ${key} of ${action.name} was given with another input (send a new key for another call)`,
            });
          }

          const replayed =
            kept === undefined ? Option.none() : decodeOutcome(kept.outcome);

          if (Option.isSome(replayed)) {
            return yield* replayed.value;
          }

          const exit = yield* Effect.exit(answer);

          const keeps =
            Exit.isSuccess(exit) ||
            exit.cause.reasons.every(
              (reason) =>
                Cause.isFailReason(reason) && !isTransientFailure(reason.error)
            );

          const json = keeps
            ? yield* Effect.option(encodeOutcome(exit))
            : Option.none();

          if (Option.isSome(json)) {
            yield* store.set(id, {
              input: digest,
              outcome: json.value,
              at: yield* Clock.currentTimeMillis,
            });
          }

          return yield* exit;
        }).pipe(restore, Effect.ensuring(release));
      })
    );

  return (handle) => (input, reporting) => {
    const key = Predicate.hasProperty(input, field) ? input[field] : undefined;

    if (!Predicate.isString(key)) {
      return handle(input, reporting);
    }

    const answer = Effect.suspend(() => handle(input, reporting));

    return Effect.flatMap(
      Effect.all([
        principal.pipe(
          Effect.flatMap((id) => sha256Hex(JSON.stringify([id ?? null, key])))
        ),
        Effect.flatMap(canonicalInput(action.input, input), sha256Hex),
      ]),
      ([id, digest]) => run(`${action.name}/${id}`, key, digest, answer)
    );
  };
};
