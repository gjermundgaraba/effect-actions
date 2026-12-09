import { Effect, Layer, Option } from "effect";
import type { Context } from "effect";

import type * as Action from "./Action.js";
import { Anyone } from "./caller.js";
import type { Keyed } from "./caller.js";
import { dispatch } from "./dispatch.js";
import type { Dispatched, Handling } from "./dispatch.js";
import { Unauthenticated } from "./errors.js";
import type { Refusal } from "./errors.js";
import type * as Event from "./Event.js";
import { guarded } from "./feed.js";
import type { Feed, Run } from "./feed.js";
import { memoized } from "./memo.js";
import type { Memoized } from "./memo.js";

export type ErasedValue = Action.Any["input"]["Type"];

export type Contract = Action.Any | Event.Any;

/**
 * Authorization for protected contracts: it refuses, and fails with nothing else. It runs only for
 * protected actions and event types, after authentication and before the handler or the source.
 */
export type Authorize<C extends Contract, R = never> = (
  contract: C
) => Effect.Effect<void, Refusal, R>;

export type ErasedAuthorize<C = Contract> = (
  contract: C
) => Effect.Effect<void, unknown, unknown>;

export type Admit = Effect.Effect<void, unknown, unknown>;

type Serve<S> = Memoized<(keyed: Keyed | undefined) => S, unknown, unknown>;

export interface ActionEntry {
  readonly _tag: "Action";
  readonly contract: Action.Any;
  readonly serve: Serve<Dispatched>;
}

export interface EventEntry {
  readonly _tag: "Event";
  readonly contract: Event.Any;
  readonly serve: Serve<Feed>;
}

export type Entry = ActionEntry | EventEntry;

type Authorizer<C> = Memoized<ErasedAuthorize<C>, unknown, unknown>;

const serveOf = <C extends Contract, B, S>(
  contract: C,
  built: Memoized<B, unknown, unknown>,
  authorizer: Authorizer<C>,
  serve: (value: B, admit: Admit) => (keyed: Keyed | undefined) => S
): Serve<S> => {
  const { caller } = contract;

  if (caller === Anyone) {
    const served = memoized(
      Effect.map(Effect.service(built.key), (value) =>
        serve(value, Effect.void)
      )
    );

    return {
      key: served.key,
      layer: Layer.provide(served.layer, built.layer),
    };
  }

  const served = memoized(
    Effect.gen(function* () {
      const before = yield* authorizer.key;

      const admit = Effect.flatMap(Effect.serviceOption(caller), (identity) =>
        Option.isSome(identity)
          ? Effect.suspend(() => before(contract))
          : Effect.fail(new Unauthenticated())
      );

      return serve(yield* built.key, admit);
    })
  );

  return {
    key: served.key,
    layer: Layer.provide(
      served.layer,
      Layer.merge(built.layer, authorizer.layer)
    ),
  };
};

export const actionEntry = (
  action: Action.Any,
  handling: Memoized<Handling, unknown, unknown>,
  authorizer: Authorizer<Action.Any>
): ActionEntry => ({
  _tag: "Action",
  contract: action,
  serve: serveOf(
    action,
    handling,
    authorizer,
    (handled, admit) => (keyed) => dispatch(action, handled, admit, keyed)
  ),
});

export const eventEntry = (
  event: Event.Any,
  run: Memoized<Run, unknown, unknown>,
  authorizer: Authorizer<Event.Any>
): EventEntry => ({
  _tag: "Event",
  contract: event,
  serve: serveOf(event, run, authorizer, (ran, admit) => {
    const feed = guarded(event, ran, admit);

    return () => feed;
  }),
});

/**
 * Actions and event types bound to their handlers, sources and authorizer: everything one
 * `Action.implement` or `Event.implement` call produced, one builder serving every surface. The
 * private field makes this class nominal: a structurally similar object, including one made by
 * spreading an implementation, is not an implementation. Its type parameters may be written out,
 * as a package emitting declarations prints them: `C` its contracts, `RequestServices` each
 * contract name's handler's or source's request-time requirements, `EX` and `RX` the failures and
 * services of its builder, `RA` what its authorizer reads per request, and `EAX` and `RAX` the
 * failures and services of the authorizer's builder.
 */
export class Implementation<
  C extends Contract,
  RequestServices,
  EX,
  RX,
  RA = never,
  EAX = never,
  RAX = never,
> {
  declare readonly "~request": RequestServices;
  declare readonly "~buildError": EX;
  declare readonly "~buildServices": RX;
  declare readonly "~authorizeRequest": RA;
  declare readonly "~authorizeBuildError": EAX;
  declare readonly "~authorizeBuildServices": RAX;

  /** The actions and event types this implementation answers. */
  readonly contracts: readonly C[];
  readonly #entries: readonly Entry[];

  constructor(entries: readonly Entry[]) {
    this.#entries = entries;

    const contracts: readonly Contract[] = entries.map(
      ({ contract }) => contract
    );

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    this.contracts = contracts as readonly C[];
  }

  static entriesOf(app: AnyImplementation<Contract>): readonly Entry[] {
    if (!(#entries in app)) {
      throw new Error(
        "Not an implementation made by Action.implement or Event.implement: pass the value implement returned, not a copy such as a spread; or effect-actions is installed twice"
      );
    }

    return app.#entries;
  }
}

/**
 * Any implementation, with its contracts and channels erased: the constraint of a helper generic
 * over implementations, `<App extends Action.AnyImplementation>`, whatever surface it passes them
 * to that takes actions; `AnyImplementation<C>` is one of the contracts `C`,
 * `AnyImplementation<Contract>` any at all. Each parameter is covariant, so `unknown` admits every implementation, while a value of this type owes
 * `unknown`, which no surface can be given.
 */
export type AnyImplementation<C extends Contract = Action.Any> = Implementation<
  C,
  unknown,
  unknown,
  unknown,
  unknown,
  unknown,
  unknown
>;

export type ContractOf<App> = App extends {
  readonly contracts: ReadonlyArray<infer C>;
}
  ? C
  : never;

export type ServingOf<
  Held extends Contract,
  Listed extends Contract,
> = Held extends unknown
  ? [Held] extends [Listed]
    ? Held
    : string extends Held["name"]
      ? Held
      : [Extract<Listed, Held>] extends [never]
        ? never
        : Held
  : never;

export type Serving<App, Listed extends Contract> =
  ContractOf<App> extends infer C extends Contract
    ? ServingOf<C, Listed>
    : never;

export type Protected<C extends Pick<Contract, "caller">> = C extends unknown
  ? C["caller"] extends typeof Anyone
    ? never
    : C
  : never;

type IdentityOf<K> = K extends Context.Key<infer I, unknown> ? I : never;

export type RequestOf<App, C extends Contract> = App extends {
  readonly "~request": infer R;
  readonly "~authorizeRequest": infer RA;
}
  ? Serving<App, C> extends infer H extends Contract
    ? H extends unknown
      ? unknown extends R
        ? unknown
        : | R[H["name"] & keyof R]
          | (H["caller"] extends typeof Anyone
              ? never
              : RA | IdentityOf<H["caller"]>)
      : never
    : never
  : never;

type ServesProtected<App, Listed extends Contract> = [
  Protected<Serving<App, Listed>>,
] extends [never]
  ? false
  : true;

/**
 * What a surface serving the contracts `Listed` of the implementations `App` fails with at
 * startup: their builders' and built authorizers' failures, an authorizer's only if a selected
 * protected contract needs it.
 */
export type BuildError<
  App,
  Listed extends Contract = Extract<ContractOf<App>, Contract>,
> = App extends {
  readonly "~buildError": infer EX;
  readonly "~authorizeBuildError": infer EAX;
}
  ? [Serving<App, Listed>] extends [never]
    ? never
    : EX | (ServesProtected<App, Listed> extends true ? EAX : never)
  : never;

/**
 * What a surface serving the contracts `Listed` of the implementations `App` reads at startup:
 * their builders' and built authorizers' services.
 */
export type BuildServices<
  App,
  Listed extends Contract = Extract<ContractOf<App>, Contract>,
> = App extends {
  readonly "~buildServices": infer RX;
  readonly "~authorizeBuildServices": infer RAX;
}
  ? [Serving<App, Listed>] extends [never]
    ? never
    : RX | (ServesProtected<App, Listed> extends true ? RAX : never)
  : never;
