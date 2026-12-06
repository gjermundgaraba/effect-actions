import { Effect, Option, Predicate } from "effect";
import type { Context } from "effect";
import type { HttpRouter, HttpServerResponse } from "effect/http";
import type { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";

import type * as Action from "../contract/Action.js";
import type { Anyone } from "../contract/caller.js";
import type { Codec } from "../contract/codec.js";
import { Unauthenticated } from "../contract/errors.js";
import type { Refusal } from "../contract/errors.js";
import type * as Event from "../contract/Event.js";
import type { EventOf, ServingEvents } from "../contract/feed.js";
import type {
  BuildServices,
  Protected,
  ServedRequest,
  Serving,
} from "../contract/implementation.js";

export type Security = HttpApiSecurity.HttpApiSecurity;

export type Schemes = Security | { readonly [scheme: string]: Security };

export type Credential = HttpApiSecurity.HttpApiSecurity.Type<Security>;

/**
 * What a descriptor's verifier receives: the credential its one scheme decodes, or, for a record
 * of schemes, the chosen one's name and credential.
 */
export type Presented<S extends Schemes> = [S] extends [Security]
  ? HttpApiSecurity.HttpApiSecurity.Type<S>
  : {
      readonly [K in keyof S & string]: {
        readonly scheme: K;
        readonly credential: HttpApiSecurity.HttpApiSecurity.Type<
          S[K] & Security
        >;
      };
    }[keyof S & string];

export interface Scheme {
  readonly key: string;
  readonly name: string | undefined;
  readonly security: Security;
}

export const isScheme = (security: Schemes): security is Security =>
  Predicate.isTagged(security, "Http") ||
  Predicate.isTagged(security, "ApiKey") ||
  Predicate.isTagged(security, "Basic");

export const schemesOf = (
  authentication: Pick<Any, "name" | "security">
): readonly Scheme[] => {
  const { name, security } = authentication;

  return isScheme(security)
    ? [{ key: name, name: undefined, security }]
    : Object.entries(security).map(([scheme, entry]) => ({
        key: `${name}.${scheme}`,
        name: scheme,
        security: entry,
      }));
};

/** The provider of a descriptor's verifier: a type of its own, apart from the actor. */
export interface Provider<I, Name extends string = string> {
  readonly "~effect-actions/Authentication": I;
  readonly "~effect-actions/Authentication/Name": Name;
}

export interface SecurityMiddleware<I, Name extends string = string> {
  readonly "~effect-actions/Authentication/Security": Name;
  readonly "~effect/http-api/HttpApiMiddleware": {
    readonly provides: I;
    readonly requires: never;
    readonly error: never;
    readonly clientError: never;
    readonly requiredForClient: false;
  };
}

type Response = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unknown,
  unknown
>;

export interface Runtime {
  readonly descriptor: unknown;
  readonly authenticate: Effect.Effect<unknown, unknown, unknown>;
  readonly middleware: Readonly<Record<string, (route: Response) => Response>>;
  readonly stepUp: HttpApiMiddleware.HttpApiMiddleware<never, never, never>;
  readonly http: <E, R>(
    route: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    optional: boolean
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | HttpRouter.Provided
  >;
  readonly route: <E, R>(
    route: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    Exclude<E, Refusal>,
    HttpRouter.Provided
  >;
}

export type VerifierFailure = Action.Errors[number]["Type"];

/**
 * What `Authentication.make` declares: its name, the identity it authenticates, its scheme,
 * and what its verifier may fail with besides a refusal. The `~` keys are the library's own
 * wiring, which no host composes.
 */
export interface Descriptor<
  I,
  A,
  S extends Schemes,
  Name extends string = string,
  E extends Action.Errors = readonly [],
> {
  readonly name: Name;
  readonly identity: Context.Key<I, A>;
  readonly security: S;
  /** `Options.error` of `make`, as a list. */
  readonly error: E;
  /** `Options.principal` of `make`, the stable id of an identity. */
  principal(identity: A): string;
  /** `Options.schema` of `make`, how an identity is kept, where given. */
  readonly schema?: Codec | undefined;
  readonly "~provider": Context.Key<Provider<I, Name>, Runtime>;
  readonly "~middleware": Context.Key<SecurityMiddleware<I, Name>, unknown>;
  readonly "~verified": Context.Key<never, unknown>;
}

/**
 * Any descriptor `make` returns, named so a package emitting declarations can export one, and a
 * binding name one.
 */
export type Any = Descriptor<unknown, unknown, Schemes, string, Action.Errors>;

export type Identity<A extends Pick<Action.Any, "caller">> = [A] extends [never]
  ? never
  : A["caller"] extends Context.Key<infer I, unknown>
    ? I
    : never;

type Covered<A extends Pick<Action.Any, "caller">> =
  Exclude<A["caller"], typeof Anyone> extends Context.Key<infer I, unknown>
    ? I
    : never;

export type Required<A extends Pick<Action.Any, "caller">> = [
  Protected<A>,
] extends [never]
  ? { readonly authentication?: Any }
  : {
      readonly authentication: Descriptor<
        Covered<Protected<A>>,
        unknown,
        Schemes,
        string,
        Action.Errors
      >;
    };

export type ProviderOf<D> =
  D extends Descriptor<infer I, unknown, Schemes, infer Name, Action.Errors>
    ? Provider<I, Name>
    : never;

export type PublicOnly<
  Actions extends ReadonlyArray<Pick<Action.Any, "caller">>,
> = [Exclude<Actions[number], { readonly caller: typeof Anyone }>] extends [
  never,
]
  ? unknown
  : {
      readonly "Protected actions take options naming their authentication": never;
    };

export type DescriptorOf<O> = [O] extends [
  { readonly authentication: infer D extends Any },
]
  ? D
  : undefined;

export type Matching<A extends Pick<Action.Any, "caller">, D> =
  unknown extends Covered<Protected<A>>
    ? unknown
    : [
          Exclude<
            Covered<Protected<A>>,
            D extends Descriptor<
              infer I,
              unknown,
              Schemes,
              string,
              Action.Errors
            >
              ? I
              : never
          >,
        ] extends [never]
      ? unknown
      : {
          readonly "Authentication descriptor does not cover every protected action": never;
        };

type PublicRequest<App, A extends Action.Any> = ServedRequest<
  App,
  Extract<A, { readonly caller: typeof Anyone }>
>;

type ProtectedRequestLessIdentity<App, A extends Action.Any> = Exclude<
  ServedRequest<App, Protected<A>>,
  Identity<Protected<A>>
>;

export type RemoteRequest<App, A extends Action.Any> =
  | PublicRequest<App, A>
  | ProtectedRequestLessIdentity<App, A>;

export type LayerIdentity<App, A extends Action.Any, E extends Event.Any> = [
  | Extract<Serving<App, A>, { readonly caller: typeof Anyone }>
  | Extract<ServingEvents<App, E>, { readonly caller: typeof Anyone }>,
] extends [never]
  ? Identity<Protected<Serving<App, A>> | Protected<ServingEvents<App, E>>>
  : never;

export type ServerBuildServices<App, A extends Action.Any> = App extends unknown
  ? BuildServices<App, A> extends infer R
    ? R extends Identity<Protected<A>>
      ? {
          readonly "A builder yields the caller, which a server has per request: yield it in a handler or an authorizer": {
            readonly caller: R;
            readonly builderOf: Serving<App, A>["name"];
          };
        }
      : R
    : never
  : never;

export type VerifierError<
  A extends Pick<Action.Any, "caller">,
  D,
> = A["caller"] extends typeof Anyone
  ? never
  : D extends { readonly error: infer E extends Action.Errors }
    ? E[number]
    : never;

export type ServedProvider<
  App,
  A extends Action.Any,
  D,
  E extends Event.Any = EventOf<App>,
> = [Protected<Serving<App, A>> | Protected<E>] extends [never]
  ? never
  : ProviderOf<D>;

export const providerOf = <I, Name extends string>(
  auth: Descriptor<I, unknown, Schemes, Name, Action.Errors>
): Effect.Effect<Runtime, never, Provider<I, Name>> =>
  Effect.filterOrElse(
    Effect.service(auth["~provider"]),
    (provider) => provider.descriptor === auth,
    () =>
      Effect.die(
        new Error(
          `Authentication "${auth.name}": the descriptor named here is not the one its provider was built from (build both from one descriptor)`
        )
      )
  );

export const promote = <A, E, R>(
  auth: Any,
  run: Effect.Effect<A, E, R>
): Effect.Effect<A, E | Unauthenticated, R> =>
  Effect.flatMap(
    Effect.serviceOption(auth["~verified"]),
    (actor): Effect.Effect<A, E | Unauthenticated, R> =>
      Option.isSome(actor)
        ? Effect.provideService(run, auth.identity, actor.value)
        : Effect.fail(new Unauthenticated())
  );
