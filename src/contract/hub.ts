import { Cause, Context, Effect, Layer, Queue, Stream } from "effect";
import type { Scope } from "effect";
import * as Reactivity from "effect/reactivity/Reactivity";

import type * as Event from "./Event.js";
import { makeLogStore, memoryStorage } from "./log.js";
import type { Bounds, LogStorage, LogStore } from "./log.js";
import { uniqueKey } from "./memo.js";
import { reported } from "./reported.js";

/** What `notify` and `publish` take: the key whose subscribers they reach. */
export interface KeyOptions {
  /**
   * Reach only the subscribers whose source's `key` answers this, such as one room's; without
   * it, every subscriber of the event. A subscriber of a source without `key` is reached either way.
   */
  readonly key?: string | undefined;
}

type ErasedEmitted = Event.Emitted<Event.Any>;

export type Wakes = (
  key: string | undefined
) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>;

export interface Checking {
  readonly wakes: Wakes;
  readonly revision: (key: string | undefined) => Effect.Effect<string>;
}

export interface Logging {
  readonly wakes: Wakes;
  readonly read: LogStore<ErasedEmitted>["read"];
}

export interface RevisionStorage {
  readonly epoch: string;
  readonly get: (name: string) => Effect.Effect<number>;
  readonly bump: (names: readonly string[]) => Effect.Effect<void>;
}

export const memoryRevisions = (): RevisionStorage => {
  const counts = new Map<string, number>();

  return {
    epoch: globalThis.crypto.randomUUID(),
    get: (name) => Effect.sync(() => counts.get(name) ?? 0),
    bump: (names) =>
      Effect.sync(() => {
        for (const name of names) {
          counts.set(name, (counts.get(name) ?? 0) + 1);
        }
      }),
  };
};

export const attach: unique symbol = Symbol("effect-actions/Event/attach");

const everyKey = (event: Event.Any) => event.name;

const noKey = (event: Event.Any) => `${event.name}\u0000`;

const ofKey = (event: Event.Any, key: string) => `${event.name}\u0000=${key}`;

const namesOf = (event: Event.Any, key: string | undefined) => [
  everyKey(event),
  key === undefined ? noKey(event) : ofKey(event, key),
];

/**
 * Where an event's occurrences are announced as they happen: `notify` wakes the subscribers of a
 * check source to read now, and `publish` appends an occurrence to a log source, both reaching
 * the subscribers of one `key` or every one. Domain code yields it as it yields a store, and an
 * entrypoint provides one implementation: `Event.layerMemory`, kept in a process's memory, or
 * `Stored.layerEvents`, kept in a database.
 * Every surface serving events and `Action.client` watching them need it.
 *
 * **Gotchas**
 *
 * - The handlers announcing and the surfaces serving must share one, as they share a store: built separately, as a test building its handlers under a `provide` of their own does, each has its own, and an announcement reaches no subscriber of the other.
 * - An event no implementation attached here has no subscribers here: `publish` does nothing for it, and `notify` only moves its revision, so a current source attached later answers the change.
 * - `notify` of a log source and `publish` to a check source die naming the other: a check source reads your store, so write there and notify; a log source keeps what you publish.
 */
export class Events extends Context.Service<
  Events,
  {
    /** Wakes the subscribers of `event`'s check source to read it now, rather than at their next poll. */
    readonly notify: (
      event: Event.Any,
      options?: KeyOptions
    ) => Effect.Effect<void>;
    /** Appends `emitted` to `event`'s log, delivering it to the log source's subscribers now. */
    readonly publish: <E extends Event.Any>(
      event: E,
      emitted: Event.Emitted<E>,
      options?: KeyOptions
    ) => Effect.Effect<void>;
    readonly [attach]: Attachments;
  }
>()("effect-actions/Event/Events") {}

export interface Attachments {
  readonly check: (
    event: Event.Any
  ) => Effect.Effect<Checking, never, Scope.Scope>;
  readonly log: (
    event: Event.Any,
    bounds: Bounds | undefined,
    emit: Emitting | undefined
  ) => Effect.Effect<Logging, never, Scope.Scope>;
}

type Emitting = Stream.Stream<ErasedEmitted & KeyOptions>;

interface Held {
  readonly emit: Emitting;
}

interface Kept {
  readonly store: LogStore<ErasedEmitted>;
  readonly waiting: Set<Held>;
  feeding: boolean;
}

export const reaches = (target: string | undefined, key: string | undefined) =>
  target === undefined || key === undefined || target === key;

const holding = <A>(
  set: Set<A>,
  value: A
): Effect.Effect<A, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      set.add(value);

      return value;
    }),
    () => Effect.sync(() => set.delete(value))
  );

export interface MakeEventsOptions {
  readonly log: (event: Event.Any) => LogStorage<ErasedEmitted>;
  readonly revisions?: RevisionStorage | undefined;
  readonly changed?: (() => void) | undefined;
}

export const makeEvents = (
  options: MakeEventsOptions
): Effect.Effect<
  Events["Service"],
  never,
  Scope.Scope | Reactivity.Reactivity
> =>
  Effect.gen(function* () {
    const revisions = options.revisions ?? memoryRevisions();
    const scope = yield* Effect.scope;
    const reactivity = yield* Reactivity.Reactivity;
    const build = uniqueKey();

    if (options.changed !== undefined) {
      const { changed } = options;

      yield* Effect.acquireRelease(
        Effect.sync(() => reactivity.registerUnsafe([build], changed)),
        (unregister) => Effect.sync(unregister)
      );
    }

    const scoped = (names: readonly string[]) =>
      names.map((name) => `${build}\u0000${name}`);

    const wake = (names: readonly string[]): Effect.Effect<void> =>
      Effect.contextWith((context) => {
        const current = Context.getOrUndefined(context, Reactivity.Reactivity);

        return (
          current?.registerUnsafe === reactivity.registerUnsafe
            ? current
            : reactivity
        ).invalidate([...scoped(names), build]);
      });

    const append = (
      event: Event.Any,
      kept: Kept,
      value: ErasedEmitted,
      key: string | undefined
    ) =>
      Effect.andThen(
        kept.store.append({ value, key }),
        wake(namesOf(event, key))
      );

    const wakesOf =
      (event: Event.Any): Wakes =>
      (key) =>
        Effect.flatMap(Queue.sliding<undefined>(1), (woken) =>
          Effect.as(
            Effect.acquireRelease(
              Effect.sync(() =>
                reactivity.registerUnsafe(
                  scoped(
                    key === undefined
                      ? [everyKey(event)]
                      : [noKey(event), ofKey(event, key)]
                  ),
                  () => {
                    Queue.offerUnsafe(woken, undefined);
                  }
                )
              ),
              (unregister) => Effect.sync(unregister)
            ),
            Queue.take(woken)
          )
        );

    const checks = new Map<Event.Any, Set<object>>();

    const logs = new Map<Event.Any, Kept>();

    const checkOf = (event: Event.Any) => {
      const found = checks.get(event) ?? new Set<object>();

      checks.set(event, found);

      return found;
    };

    const isCheck = (event: Event.Any) => (checks.get(event)?.size ?? 0) > 0;

    const feed = (event: Event.Any, kept: Kept): Effect.Effect<void> =>
      Effect.suspend(() => {
        const [next] = kept.feeding ? [] : kept.waiting;

        if (next === undefined) {
          return Effect.void;
        }

        kept.waiting.delete(next);
        kept.feeding = true;

        const fed = next.emit.pipe(
          Stream.runForEach(({ key, ...value }) =>
            append(event, kept, value, key)
          ),
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Cause.hasInterruptsOnly(cause) ? Effect.void : reported(cause),
            onSuccess: () =>
              Effect.logWarning(
                "A log source's emit stream ended: it appends nothing more"
              ),
          }),
          Effect.andThen(
            Effect.suspend(() => {
              kept.feeding = false;

              return feed(event, kept);
            })
          )
        );

        return Effect.asVoid(Effect.forkIn(fed, scope));
      });

    const fedBy = (event: Event.Any, kept: Kept, emit: Emitting) =>
      Effect.tap(holding(kept.waiting, { emit }), () => feed(event, kept));

    const events = Events.of({
      notify: (event, notifyOptions) =>
        Effect.suspend(() => {
          if (!isCheck(event) && logs.has(event)) {
            return Effect.die(
              new Error(
                `Event "${event.name}" has a log source, which keeps what is published: give each occurrence to publish (Event.Events.publish(event, { data }))`
              )
            );
          }

          const names = namesOf(event, notifyOptions?.key);

          return Effect.andThen(revisions.bump(names), wake(names));
        }),
      publish: (event, emitted, publishOptions) =>
        Effect.suspend(() => {
          const kept = logs.get(event);

          if (kept !== undefined) {
            return append(event, kept, emitted, publishOptions?.key);
          }

          return isCheck(event)
            ? Effect.die(
                new Error(
                  `Event "${event.name}" has a check source, which reads your store: write the occurrence there, then wake its subscribers (Event.Events.notify(event))`
                )
              )
            : Effect.void;
        }),
      [attach]: {
        check: (event) =>
          Effect.map(holding(checkOf(event), {}), (): Checking => ({
            wakes: wakesOf(event),
            revision: (key) =>
              key === undefined
                ? Effect.map(
                    revisions.get(everyKey(event)),
                    (count) => `${revisions.epoch}:${count}`
                  )
                : Effect.map(
                    Effect.all([
                      revisions.get(noKey(event)),
                      revisions.get(ofKey(event, key)),
                    ]),
                    ([unkeyed, keyed]) =>
                      `${revisions.epoch}:${unkeyed + keyed}:${key}`
                  ),
          })),
        log: (event, bounds, emit) =>
          Effect.suspend(() => {
            const kept = logs.get(event) ?? {
              store: makeLogStore(options.log(event), bounds),
              waiting: new Set(),
              feeding: false,
            };

            logs.set(event, kept);

            return Effect.as(
              emit === undefined ? Effect.void : fedBy(event, kept, emit),
              { wakes: wakesOf(event), read: kept.store.read }
            );
          }),
      },
    });

    return events;
  });

/**
 * An `Events` kept in the memory of the process that builds it: for a server holding its
 * subscribers' connections itself, such as Node's, and for tests.
 *
 * **Gotchas**
 *
 * - Build it once, around the handlers that announce and the surfaces that serve, as a store is: each build is its own.
 * - A log lives as long as this build, through rebuilds of the implementations attached to it: a restart forgets it, and a subscriber resuming from one of its cursors receives a gap.
 * - Several builds of one log source share its log, and its `emit` feeds it from one build at a time, so nothing is appended twice.
 * - It also provides the `Reactivity` its subscribers are woken through: a `notify` or `publish` inside `sql.withTransaction` in handlers it is provided to wakes them once the transaction commits, and none if it rolls back; a `publish` the transaction rolls back stays in the log all the same, reaching subscribers with the next wake.
 * - A `notify` or `publish` from a fiber forked inside `sql.withTransaction` that runs after the transaction ends dies: fork it with `Context.omit(sql.transactionService)`.
 */
export const layerMemory: Layer.Layer<Events | Reactivity.Reactivity> =
  Layer.effect(Events)(makeEvents({ log: () => memoryStorage() })).pipe(
    Layer.provideMerge(Reactivity.layer)
  );
