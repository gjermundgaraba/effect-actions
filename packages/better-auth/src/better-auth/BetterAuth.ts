import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import type { BetterAuthOptions } from "better-auth";
import { isAPIError } from "better-auth/api";
import { getCookies } from "better-auth/cookies";
import { getMigrations } from "better-auth/db/migration";
import { Context, Data, Effect, Layer, Predicate } from "effect";
import type { Scope } from "effect";
import type { HttpServerError } from "effect/http";
import {
  Cookies,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { Unavailable } from "../contract/Contract.js";
import { calling } from "./caller.js";

export { database } from "./database.js";

/** A Better Auth instance, as `betterAuth(options)` returns it, whatever its options and plugins. */
export interface Instance {
  readonly handler: (request: Request) => Promise<Response>;
  readonly api: {
    readonly [endpoint: string]: (context: never) => Promise<unknown>;
  };
  readonly options: BetterAuthOptions;
  readonly $context: Promise<{ readonly adapter: unknown }>;
  readonly $Infer: { readonly Session: unknown };
}

/** Why a Better Auth call failed: it refused the call, below 500, or it could not answer. */
export type Reason =
  | {
      readonly _tag: "Refused";
      readonly status: number;
      readonly code: string | undefined;
      readonly message: string;
    }
  | { readonly _tag: "Unavailable"; readonly cause: unknown };

/**
 * A call through `Service`'s `api` failed: `reason` says whether Better Auth refused it, with its
 * status and error code, or could not answer, such as its database failing.
 */
export class BetterAuthError extends Data.TaggedError("BetterAuthError")<{
  readonly reason: Reason;
}> {
  override get message(): string {
    const { reason } = this;

    return reason._tag === "Refused"
      ? `Better Auth refused the call with ${reason.status}${reason.code === undefined ? "" : ` ${reason.code}`}: ${reason.message}`
      : "Better Auth could not answer the call";
  }
}

/**
 * `migrate` found tables it cannot bring to Better Auth's schema: `problems` holds Better Auth's
 * own sentence for each, such as a required column missing from a table that holds rows, or one
 * Better Auth never writes, and nothing was migrated.
 */
export class SchemaDrift extends Data.TaggedError("SchemaDrift")<{
  readonly problems: readonly string[];
}> {
  override get message(): string {
    return `Better Auth's tables drifted from its schema:\n${this.problems.join("\n")}`;
  }
}

const reasonOf = (cause: unknown): Reason => {
  if (isAPIError(cause) && cause.statusCode < 500) {
    return {
      _tag: "Refused",
      status: cause.statusCode,
      code: cause.body?.code,
      message: cause.body?.message ?? cause.message,
    };
  }

  return { _tag: "Unavailable", cause };
};

const attempt = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new BetterAuthError({ reason: reasonOf(cause) }),
  });

type Called<F> = F extends (...args: infer P) => Promise<infer R>
  ? {
      (
        context: NonNullable<P[0]> & { readonly returnHeaders: true }
      ): Effect.Effect<
        { readonly headers: Headers; readonly response: Awaited<R> },
        BetterAuthError
      >;
      (...args: P): Effect.Effect<Awaited<R>, BetterAuthError>;
    }
  : never;

interface SessionContext {
  readonly headers: Headers;
  readonly query?:
    | {
        readonly disableCookieCache?: boolean;
        readonly disableRefresh?: boolean;
      }
    | undefined;
}

/** The session `getSession` resolves for the instance `A`, its plugins' fields included. */
export type SessionOf<A extends Instance> = A["$Infer"]["Session"];

/** `A`'s `auth.api`, each endpoint an Effect failing with `BetterAuthError`. */
export type Api<A extends Instance> = {
  readonly [K in keyof A["api"]]: K extends "getSession"
    ? {
        (
          context: SessionContext & { readonly returnHeaders: true }
        ): Effect.Effect<
          { readonly headers: Headers; readonly response: SessionOf<A> | null },
          BetterAuthError
        >;
        (
          context: SessionContext
        ): Effect.Effect<SessionOf<A> | null, BetterAuthError>;
      }
    : Called<A["api"][K]>;
};

/** What a `Service` holds: the instance, its `api` as Effects, and its session cookie's name. */
export interface Auth<A extends Instance> {
  /** The instance itself, for what `api` does not cover. */
  readonly instance: A;
  /**
   * Each `auth.api` endpoint as an Effect: `getSession({ headers })`, and with
   * `returnHeaders: true` the headers Better Auth answers with, such as a renewed cookie.
   */
  readonly api: Api<A>;
  /** The session cookie's name in this deployment, as Better Auth sets it. */
  readonly cookie: string;
}

/**
 * The name the instance `auth` gives its session cookie: `better-auth.session_token`, after
 * `advanced.cookiePrefix` or `advanced.cookies.session_token.name`, with `__Secure-` first over
 * HTTPS. A server gives it to `Contract.credentials({ cookie })` for the descriptor it serves.
 */
export const sessionCookie = (auth: Pick<Instance, "options">): string =>
  getCookies(auth.options).sessionToken.name;

type Endpoint = (context?: unknown) => Promise<unknown>;

const make = <A extends Instance>(instance: A) =>
  Effect.map(
    attempt(async () => await instance.$context),
    ({ adapter }): Auth<A> => ({
      instance,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      api: Object.fromEntries(
        Object.entries(instance.api).map(([name, endpoint]) => [
          name,
          (context?: unknown) =>
            Effect.flatMap(Effect.context(), (caller) =>
              attempt(
                async () =>
                  await calling(
                    adapter,
                    caller,
                    async () =>
                      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
                      await (endpoint as Endpoint)(context)
                  )
              )
            ),
        ])
      ) as Api<A>,
      cookie: sessionCookie(instance),
    })
  );

const migrate = Effect.fnUntraced(function* (options: BetterAuthOptions) {
  if (
    options.database === undefined ||
    Predicate.isFunction(options.database)
  ) {
    return yield* Effect.die(
      new Error(
        "migrate runs Better Auth's migrations over BetterAuth.database or a database Better Auth reads through Kysely, not over an adapter: run that adapter's own migrations"
      )
    );
  }

  const migrations = yield* attempt(
    async () => await getMigrations(options, { throwOnUnsafe: false })
  );

  const problems = [...migrations.schemaProblems, ...migrations.unsafeChanges];

  if (problems.length > 0) {
    return yield* new SchemaDrift({ problems });
  }

  yield* attempt(async () => {
    await migrations.runMigrations();
  });
});

/** What `Service` returns: a `Context.Service` class with the layer building it and its routes. */
export type ServiceClass<
  Self,
  Id extends string,
  A extends Instance,
  E,
  R,
> = Context.ServiceClass<Self, Id, Auth<A>> & {
  /**
   * Builds the instance and awaits its `$context`, so a bad secret or an unreachable database
   * fails the build with `BetterAuthError`.
   */
  readonly layer: Layer.Layer<
    Self,
    E | BetterAuthError,
    Exclude<R, Scope.Scope>
  >;
  /**
   * Runs Better Auth's migrations, creating the tables and columns its options and plugins
   * write, as `Layer.effectDiscard(Auth.migrate)` at startup. It fails with `SchemaDrift`, and
   * migrates nothing, when a table cannot be brought to Better Auth's schema, such as one holding rows that lacks a required column.
   *
   * **Gotchas**
   *
   * - Over an adapter other than `BetterAuth.database`, such as `memoryAdapter`, Drizzle's or Prisma's, it dies: that adapter's own tool migrates its tables.
   */
  readonly migrate: Effect.Effect<void, BetterAuthError | SchemaDrift, Self>;
  /**
   * Native routes serving Better Auth's own endpoints, everything under its `basePath`
   * (`/api/auth` when left out), or only the `paths` under it given.
   */
  readonly routes: (options?: {
    readonly paths?: ReadonlyArray<`/${string}`> | undefined;
  }) => Layer.Layer<
    never,
    never,
    | HttpRouter.HttpRouter
    | HttpRouter.Request<"Error", HttpServerError.HttpServerError>
    | Self
  >;
};

/**
 * Declares a Better Auth instance as a service: `class Auth extends BetterAuth.Service<Auth>()("app/Auth", betterAuth({ … })) {}`,
 * or an Effect building the instance, such as from configuration. Any setup plugs in unchanged:
 * it takes the instance, never its options. `Auth.layer` builds it; `Auth.routes()` serves Better
 * Auth's own endpoints, such as sign-in; `layer` protects actions with it.
 * Guide: `docs/BetterAuth.md` in this package; in an application: `examples/better-auth-notes/src/auth/`.
 */
export const Service =
  <Self>() =>
  <const Id extends string, A extends Instance, E = never, R = never>(
    id: Id,
    instance: A | Effect.Effect<A, E, R>
  ): ServiceClass<Self, Id, A, E, R> => {
    const Tag = Context.Service<Self, Auth<A>>()(id);

    const built = Effect.isEffect(instance)
      ? Effect.flatMap(instance, make)
      : make(instance);

    return Object.assign(Tag, {
      layer: Layer.effect(Tag, built),
      migrate: Tag.use(({ instance: auth }) => migrate(auth.options)),
      routes: (options?: {
        readonly paths?: ReadonlyArray<`/${string}`> | undefined;
      }) =>
        Layer.unwrap(
          Tag.useSync(({ instance: auth }) => {
            const base = (auth.options.basePath ?? "/api/auth").replace(
              /^\/+/u,
              ""
            );

            const handle = HttpEffect.fromWebHandler(auth.handler);

            return HttpRouter.use((router) =>
              Effect.forEach(
                options?.paths ?? ["/*" as const],
                (path) => router.add("*", `/${base}${path}`, handle),
                { discard: true }
              )
            );
          })
        ),
    });
  };

/** What `lookup` resolves: the session, or `null`, and the headers to answer with, such as a renewed cookie. */
export interface Lookup<L> {
  readonly headers?: Headers | undefined;
  readonly response: L | null;
}

/** What `layer` takes besides the descriptor, the service and the identity rule. */
export interface LayerOptions<A extends Instance, L> {
  /**
   * How a request's headers become a session, replacing `getSession({ headers, returnHeaders: true })`:
   * a `null` response, or an `APIError` below 500, refuses the caller; any other failure is
   * `Contract.Unavailable`.
   */
  readonly lookup?: (auth: A, headers: Headers) => Promise<Lookup<L>>;
}

type Published<
  Name extends string,
  I,
  Id,
  S extends Authentication.Any["security"],
  E extends Action.Errors,
  P extends Authentication.LayerOptions<unknown, unknown>["protectedResource"],
> = NonNullable<
  Parameters<
    typeof Authentication.layer<Name, I, Id, S, E, never, never, never, P>
  >[2]
>;

type Declaring<E extends Action.Errors> = [Unavailable] extends [
  E[number]["Type"],
]
  ? unknown
  : { readonly error: "a list holding Contract.Unavailable" };

type GetSession = (context: {
  readonly headers: Headers;
  readonly returnHeaders: true;
}) => Promise<Lookup<never>>;

const defaultLookup = async (auth: Instance, headers: Headers) => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const getSession = auth.api["getSession"] as GetSession;

  return await getSession({ headers, returnHeaders: true });
};

const forward = (headers: Headers | undefined) => {
  const cookies = headers?.getSetCookie() ?? [];

  return cookies.length === 0
    ? Effect.void
    : HttpEffect.appendPreResponseHandler((_request, response) =>
        Effect.succeed(
          HttpServerResponse.mergeCookies(
            response,
            Cookies.fromSetCookie(cookies)
          )
        )
      );
};

const cookiesOf = (security: Authentication.Any["security"]) =>
  Object.values("_tag" in security ? { security } : security).flatMap(
    (scheme) =>
      scheme._tag === "ApiKey" && scheme.in === "cookie" ? [scheme.key] : []
  );

/**
 * The provider of `descriptor`, from Better Auth: each request's headers go to the `service`'s
 * instance, whose plugins decide which credential, a cookie, a `bearer()` token or an API key,
 * resolves the session, and `identity` turns that session into the caller, or refuses it. The
 * cookies Better Auth answers with, such as a renewed session's, reach the response.
 *
 * **Gotchas**
 *
 * - The descriptor declares `Contract.Unavailable` in its `error`, or it is a type error: a lookup failing for any reason but the credential, such as the database, answers 503, never 401.
 * - A cookie scheme of the descriptor named otherwise than the instance's session cookie dies at build, its message naming `sessionCookie`: build the server's descriptor with `Contract.credentials({ cookie: BetterAuth.sessionCookie(auth) })`.
 * - Better Auth, not the descriptor's order, decides between credentials: with `bearer()`, a token whose signature fails falls back to the session cookie sent with it, and the call succeeds as the cookie's user.
 * - Over `ActionRpc` no cookie Better Auth renews reaches the client, as `Authentication.Verify` says: the session slides through `ActionHttp`, `ActionMcp` and `protect` alone.
 */
export const layer = <
  const Name extends string,
  I,
  Id,
  S extends Authentication.Any["security"],
  E extends Action.Errors,
  Self,
  SId extends string,
  A extends Instance,
  SE,
  SR,
  R,
  L = SessionOf<A>,
  P extends Authentication.LayerOptions<unknown, unknown>["protectedResource"] =
    undefined,
>(
  descriptor: Authentication.Descriptor<I, Id, S, Name, E> & Declaring<E>,
  service: ServiceClass<Self, SId, A, SE, SR>,
  identity: (
    session: NoInfer<L>
  ) => Effect.Effect<NoInfer<Id>, Action.Refusal | E[number]["Type"], R>,
  options?: LayerOptions<A, L> & Published<Name, I, Id, S, E, P>
) => {
  const lookup = options?.lookup ?? defaultLookup;

  return Authentication.layer(
    descriptor,
    Effect.gen(function* () {
      const { instance, cookie } = yield* service;

      const strange = cookiesOf(descriptor.security).filter(
        (name) => name !== cookie
      );

      if (strange.length > 0) {
        return yield* Effect.die(
          new Error(
            `Authentication "${descriptor.name}" reads the cookie ${strange.join(", ")}, but Better Auth names its session cookie ${cookie}: build the server's descriptor with Contract.credentials({ cookie: BetterAuth.sessionCookie(auth) })`
          )
        );
      }

      return () =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;

          const found = yield* Effect.tryPromise({
            try: async () =>
              await lookup(instance, new Headers(request.headers)),
            catch: (cause) =>
              isAPIError(cause) && cause.statusCode < 500
                ? new Action.Unauthenticated()
                : new Unavailable(),
          });

          yield* forward(found.headers);

          if (found.response === null) {
            return yield* new Action.Unauthenticated();
          }

          return yield* identity(found.response);
        });
    }),
    options
  );
};
