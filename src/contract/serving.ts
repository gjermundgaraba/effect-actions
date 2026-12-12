import { Array, Effect, Filter, Layer, Option, pipe } from "effect";

import type * as Action from "./Action.js";
import { Anyone, assertAuthentication } from "./caller.js";
import type { Keyed, Proving } from "./caller.js";
import { dispatch } from "./dispatch.js";
import type { Bound } from "./dispatch.js";
import type * as Event from "./Event.js";
import { guarded } from "./feed.js";
import type { Feed } from "./feed.js";
import { Implementation } from "./implementation.js";
import type {
  AnyImplementation,
  Contract,
  ContractOf,
  Entry,
} from "./implementation.js";
import { assertDistinct, assertOnce, heldOnce } from "./names.js";

export type Served =
  | AnyImplementation<Contract>
  | ReadonlyArray<AnyImplementation<Contract>>;

export type ServedActions = AnyImplementation | readonly AnyImplementation[];

export type Member<S> = S extends ReadonlyArray<infer App> ? App : S;

export interface Selection<C extends Contract> {
  readonly contracts?: readonly C[] | undefined;
}

export type Selected<O, All extends Contract> = O extends {
  readonly contracts: ReadonlyArray<infer C>;
}
  ? Extract<C, All>
  : All;

export type SelectedOf<O, Apps extends Served> = Selected<
  O,
  ContractOf<Member<Apps>>
>;

export type MiddlewareOf<O, L extends readonly unknown[]> = O extends {
  readonly middleware: infer M extends L;
}
  ? M
  : O extends { readonly middleware?: infer M extends L | undefined }
    ? "middleware" extends keyof O
      ? ReadonlyArray<NonNullable<M>[number]>
      : []
    : [];

export type Offered<O, All extends Contract> = [Listing<O>] extends [never]
  ? All
  : Extract<All, Listing<O> extends ReadonlyArray<infer C> ? C : never>;

type Listing<O> = O extends unknown
  ? NonNullable<O["contracts" & keyof O]>
  : never;

export const notHeld = {
  byImplementation: {
    why: "no implementation holds it",
    fix: "pass the implementation holding it, or list the contract it implements",
    holder: "they do not hold: list the one they hold",
  },
  byBinding: {
    why: "the binding does not hold it",
    fix: "add it to the binding's actions",
    holder: "it does not hold: list the one it holds",
  },
} as const;

const markingOthers = (
  contracts: ReadonlyArray<Pick<Contract, "name">>,
  names: ReadonlySet<string>
) =>
  pipe(
    contracts,
    Array.map(({ name }) =>
      names.has(name) ? `${name} (another contract)` : name
    ),
    Array.join(", ")
  );

export const assertHeld = <C extends Pick<Contract, "name">>(
  { why, fix, holder }: (typeof notHeld)[keyof typeof notHeld],
  listed: readonly C[],
  held: readonly C[]
): void => {
  const missing = Array.filter(listed, (contract) => !held.includes(contract));

  if (Array.isArrayNonEmpty(missing)) {
    const names = new Set(Array.map(held, ({ name }) => name));
    const sameName = Array.some(missing, ({ name }) => names.has(name));

    throw new Error(
      `Listed in contracts, but ${why}: ${markingOthers(missing, names)} (${fix}${sameName ? `; one marked (another contract) is a contract of that name ${holder}` : ""})`
    );
  }
};

export interface Picked {
  readonly entries: readonly Entry[];
  readonly actions: readonly Action.Any[];
  readonly events: readonly Event.Any[];
}

const pickedOf = (entries: readonly Entry[]): Picked => ({
  entries,
  actions: Array.flatMap(entries, (entry) =>
    entry._tag === "Action" ? [entry.contract] : []
  ),
  events: Array.flatMap(entries, (entry) =>
    entry._tag === "Event" ? [entry.contract] : []
  ),
});

const entriesOf = (served: Served): readonly Entry[] =>
  Array.flatMap(Array.ensure(served), (app) => Implementation.entriesOf(app));

const pick = (
  entries: readonly Entry[],
  listed: readonly Contract[] | undefined
): Picked => {
  if (listed === undefined) {
    return pickedOf(entries);
  }

  assertHeld(
    notHeld.byImplementation,
    listed,
    Array.map(entries, ({ contract }) => contract)
  );

  return pickedOf(
    Array.filter(entries, ({ contract }) => listed.includes(contract))
  );
};

export const selectFrom = (
  served: Served,
  listed: readonly Contract[] | undefined
): Picked => pick(entriesOf(served), listed);

export const servingOf = <D extends Proving>(
  binding: {
    readonly actions: readonly Action.Any[];
    readonly events: readonly Event.Any[];
    readonly authentication?: D | undefined;
  },
  served: Served,
  options: {
    readonly contracts?: readonly Contract[] | undefined;
    readonly middleware?: ReadonlyArray<{ readonly key: string }> | undefined;
  }
) => {
  const bound: readonly Contract[] = [...binding.actions, ...binding.events];

  if (options.contracts !== undefined) {
    assertHeld(notHeld.byBinding, options.contracts, bound);
  }

  const picked =
    options.contracts === undefined
      ? pickedOf(
          Array.filter(entriesOf(served), ({ contract }) =>
            bound.includes(contract)
          )
        )
      : pick(entriesOf(served), options.contracts);

  const { actions, events } = picked;

  assertOnce("served action", actions, heldOnce);
  assertOnce("served event", events, heldOnce);
  assertAuthentication(actions, binding.authentication);
  assertAuthentication(events, binding.authentication, "event");
  assertDistinct("middleware", options.middleware ?? [], (key) => key.key, {
    fix: "list each middleware once",
  });

  return {
    ...picked,
    authentication: Array.some(
      [...actions, ...events],
      (contract) => contract.caller !== Anyone
    )
      ? binding.authentication
      : undefined,
  };
};

export const servedOf = (
  entries: readonly Entry[],
  keyed: Keyed | undefined
): Effect.Effect<
  { readonly bound: Bound; readonly feeds: readonly Feed[] },
  never,
  unknown
> =>
  Effect.gen(function* () {
    const [actions, events] = Array.partition(entries, Filter.tagged("Action"));

    const bound = yield* Effect.forEach(actions, ({ contract, prepared }) =>
      Effect.map(
        prepared.key,
        ({ built, admit }) =>
          [contract, dispatch(contract, built, admit, keyed)] as const
      )
    );

    const feeds = yield* Effect.forEach(events, ({ contract, prepared }) =>
      Effect.map(prepared.key, ({ built, admit }) =>
        guarded(contract, built, admit, keyed)
      )
    );

    return { bound, feeds };
  });

export const builderOf = (
  entries: readonly Entry[]
): Layer.Layer<never, unknown, unknown> =>
  Layer.mergeAll(
    Layer.empty,
    ...Array.map(entries, ({ prepared }) => prepared.layer)
  );

export const provideServed =
  (entries: readonly Entry[]) =>
  <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, unknown, unknown> =>
    Layer.provide(layer, builderOf(entries));

export const builtWith = <A>(
  entries: readonly Entry[],
  acquisition: Effect.Effect<A, unknown, unknown>
): Effect.Effect<A, unknown, unknown> =>
  Effect.gen(function* () {
    const maybeMemoMap = yield* Effect.serviceOption(Layer.CurrentMemoMap);
    const memoMap = Option.getOrElse(maybeMemoMap, Layer.makeMemoMapUnsafe);

    const scope = yield* Effect.scope;

    const context = yield* Layer.buildWithMemoMap(
      builderOf(entries),
      memoMap,
      scope
    );

    return yield* Effect.provideContext(acquisition, context);
  });
