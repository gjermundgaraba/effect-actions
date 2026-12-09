import { Array as Arr, Effect, Layer, Option } from "effect";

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
  readonly actions?: readonly C[] | undefined;
}

export type Selected<O, All extends Contract> = O extends {
  readonly actions: ReadonlyArray<infer C>;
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
  ? NonNullable<O["actions" & keyof O]>
  : never;

export type Known<O, Keys> = {
  readonly [
    K in Exclude<
      O extends unknown ? keyof O : never,
      keyof Keys
    > as string extends K ? never : number extends K ? never : K
  ]?: never;
};

export type OptionalUnless<O, Given> = {} extends O
  ? [options?: Given]
  : [options: Given];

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
  contracts
    .map(({ name }) => (names.has(name) ? `${name} (another contract)` : name))
    .join(", ");

export const assertHeld = <C extends Pick<Contract, "name">>(
  { why, fix, holder }: (typeof notHeld)[keyof typeof notHeld],
  listed: readonly C[],
  held: readonly C[]
): void => {
  const missing = listed.filter((contract) => !held.includes(contract));

  if (missing.length > 0) {
    const names = new Set(held.map(({ name }) => name));
    const sameName = missing.some(({ name }) => names.has(name));

    throw new Error(
      `Listed in actions, but ${why}: ${markingOthers(missing, names)} (${fix}${sameName ? `; one marked (another contract) is a contract of that name ${holder}` : ""})`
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
  actions: entries.flatMap((entry) =>
    entry._tag === "Action" ? [entry.contract] : []
  ),
  events: entries.flatMap((entry) =>
    entry._tag === "Event" ? [entry.contract] : []
  ),
});

const entriesOf = (served: Served): readonly Entry[] =>
  Arr.ensure(served).flatMap((app) => Implementation.entriesOf(app));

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
    entries.map(({ contract }) => contract)
  );

  return pickedOf(entries.filter(({ contract }) => listed.includes(contract)));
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
    readonly actions?: readonly Contract[] | undefined;
    readonly middleware?: ReadonlyArray<{ readonly key: string }> | undefined;
  }
) => {
  const bound: readonly Contract[] = [...binding.actions, ...binding.events];

  if (options.actions !== undefined) {
    assertHeld(notHeld.byBinding, options.actions, bound);
  }

  const picked =
    options.actions === undefined
      ? pickedOf(
          entriesOf(served).filter(({ contract }) => bound.includes(contract))
        )
      : pick(entriesOf(served), options.actions);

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
    authentication: [...actions, ...events].some(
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
    const actions = entries.flatMap((entry) =>
      entry._tag === "Action" ? [entry] : []
    );

    const events = entries.flatMap((entry) =>
      entry._tag === "Event" ? [entry] : []
    );

    const bound = yield* Effect.forEach(actions, ({ contract, prepared }) =>
      Effect.map(
        prepared.key,
        ({ built, admit }) =>
          [contract, dispatch(contract, built, admit, keyed)] as const
      )
    );

    const feeds = yield* Effect.forEach(events, ({ contract, prepared }) =>
      Effect.map(prepared.key, ({ built, admit }) =>
        guarded(contract, built, admit)
      )
    );

    return { bound, feeds };
  });

export const builderOf = (
  entries: readonly Entry[]
): Layer.Layer<never, unknown, unknown> =>
  Layer.mergeAll(Layer.empty, ...entries.map(({ prepared }) => prepared.layer));

export const provideServed =
  (entries: readonly Entry[]) =>
  <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, unknown, unknown> =>
    Layer.provide(layer, builderOf(entries));

export const builtWith = <A>(
  entries: readonly Entry[],
  acquisition: Effect.Effect<A, unknown, unknown>
): Effect.Effect<A, unknown, unknown> =>
  Effect.gen(function* () {
    const current = yield* Effect.serviceOption(Layer.CurrentMemoMap);
    const memoMap = Option.getOrElse(current, Layer.makeMemoMapUnsafe);

    const context = yield* Layer.buildWithMemoMap(
      builderOf(entries),
      memoMap,
      yield* Effect.scope
    );

    return yield* Effect.provideContext(acquisition, context);
  });
