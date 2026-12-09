import { Array as Arr, Effect, Layer, Option } from "effect";

import type * as Action from "./Action.js";
import { Anyone, assertAuthentication } from "./caller.js";
import type { Keyed, Proving } from "./caller.js";
import type { Bound } from "./dispatch.js";
import type * as Event from "./Event.js";
import type { Feed } from "./feed.js";
import { Implementation } from "./implementation.js";
import type {
  AnyImplementation,
  Contract,
  ContractOf,
} from "./implementation.js";
import { split } from "./listed.js";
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

const heldBy = (app: AnyImplementation<Contract>): readonly Contract[] =>
  Implementation.entriesOf(app).map(({ contract }) => contract);

export const select = (
  apps: ReadonlyArray<AnyImplementation<Contract>>,
  listed: readonly Contract[] | undefined
): ReadonlyArray<AnyImplementation<Contract>> => {
  const held = apps.map(heldBy);

  if (listed === undefined) {
    return apps;
  }

  assertHeld(notHeld.byImplementation, listed, held.flat());

  return apps.flatMap((app, index) => {
    const contracts = held[index] ?? [];
    const own = contracts.filter((contract) => listed.includes(contract));

    if (own.length === 0) {
      return [];
    }

    return own.length === contracts.length
      ? [app]
      : [Implementation.share(own, app)];
  });
};

export const selectFrom = (
  served: Served,
  listed: readonly Contract[] | undefined
): ReadonlyArray<AnyImplementation<Contract>> =>
  select(Arr.ensure(served), listed);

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

  const implementations = Arr.ensure(served);
  const held = new Set(implementations.flatMap(heldBy));

  const apps = select(
    implementations,
    options.actions ?? bound.filter((contract) => held.has(contract))
  );

  const { actions, events } = split(apps.flatMap((app) => app.contracts));

  assertOnce("served action", actions, heldOnce);
  assertOnce("served event", events, heldOnce);
  assertAuthentication(actions, binding.authentication);
  assertAuthentication(events, binding.authentication, "event");
  assertDistinct("middleware", options.middleware ?? [], (key) => key.key, {
    fix: "list each middleware once",
  });

  return {
    apps,
    actions,
    events,
    authentication: [...actions, ...events].some(
      (contract) => contract.caller !== Anyone
    )
      ? binding.authentication
      : undefined,
  };
};

export const servedOf = (
  apps: ReadonlyArray<AnyImplementation<Contract>>,
  keyed: Keyed | undefined
): Effect.Effect<
  { readonly bound: Bound; readonly feeds: readonly Feed[] },
  never,
  unknown
> =>
  Effect.gen(function* () {
    const bound: Array<Bound[number]> = [];
    const feeds: Feed[] = [];

    for (const entry of apps.flatMap((app) => Implementation.entriesOf(app))) {
      if (entry._tag === "Action") {
        bound.push([entry.contract, (yield* entry.serve.key)(keyed)]);
      } else {
        feeds.push((yield* entry.serve.key)(keyed));
      }
    }

    return { bound, feeds };
  });

export const buildersOf = (
  apps: ReadonlyArray<AnyImplementation<Contract>>
): ReadonlyArray<Layer.Layer<never, unknown, unknown>> =>
  apps.map((app) => Implementation.layerOf(app));

export const provideServed =
  (apps: ReadonlyArray<AnyImplementation<Contract>>) =>
  <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, unknown, unknown> => {
    const [first, ...rest] = buildersOf(apps);

    return first === undefined
      ? layer
      : Layer.provide(layer, Layer.mergeAll(first, ...rest));
  };

export const builtWith = <A>(
  builders: ReadonlyArray<Layer.Layer<never, unknown, unknown>>,
  acquisition: Effect.Effect<A, unknown, unknown>
): Effect.Effect<A, unknown, unknown> => {
  const [first, ...rest] = builders;

  return Effect.gen(function* () {
    if (first === undefined) {
      return yield* acquisition;
    }

    const current = yield* Effect.serviceOption(Layer.CurrentMemoMap);
    const memoMap = Option.getOrElse(current, Layer.makeMemoMapUnsafe);
    const scope = yield* Effect.scope;

    const context = yield* Layer.buildWithMemoMap(
      Layer.mergeAll(first, ...rest),
      memoMap,
      scope
    );

    return yield* Effect.provideContext(acquisition, context);
  });
};
