import { getCurrentDBAdapterAsyncLocalStorage } from "@better-auth/core/context";
import type { DBTransactionAdapter } from "@better-auth/core/db/adapter";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import type { BetterAuthOptions, JWTPayload } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import {
  Cause,
  Context,
  Data,
  Effect,
  ErrorReporter,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
} from "effect";
import type { Scope } from "effect";
import {
  Cookies,
  HttpEffect,
  HttpServerError,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { HttpApiSecurity } from "effect/http-api";

import { callerOf, withCaller } from "./caller.js";
import { SqlDialect } from "./database.js";

export { database } from "./database.js";

/** A Better Auth instance, as `betterAuth(options)` returns it, whatever its options and plugins. */
export interface Instance {
  readonly handler: (request: Request) => Promise<Response>;
  readonly api: {
    readonly [endpoint: string]: (context: never) => Promise<unknown>;
  };
  readonly options: BetterAuthOptions;
  readonly $context: Promise<{
    readonly baseURL: string;
    readonly adapter: unknown;
    readonly authCookies: {
      readonly sessionToken: { readonly name: string };
    };
  }>;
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

const failed = (cause: unknown) =>
  new BetterAuthError({ reason: reasonOf(cause) });

const entered = <A>(call: (signal: AbortSignal) => Promise<A>) =>
  Effect.contextWith((context: Context.Context<never>) =>
    Effect.tryPromise({
      try: async (signal) =>
        await withCaller(context, async () => await call(signal)),
      catch: failed,
    })
  );

type PendingHooks = Parameters<
  Awaited<ReturnType<typeof getCurrentDBAdapterAsyncLocalStorage>>["run"]
>[0]["pendingHooks"];

const called = <A>(
  instance: Instance,
  call: (signal: AbortSignal) => Promise<A>
): Effect.Effect<A, BetterAuthError> => {
  const { database } = instance.options;

  const sql =
    Predicate.hasProperty(database, "dialect") &&
    database.dialect instanceof SqlDialect
      ? database.dialect.sql
      : undefined;

  if (sql === undefined) {
    return entered(call);
  }

  return Effect.flatMap(
    Effect.serviceOption(sql.transactionService),
    Option.match({
      onNone: () => entered(call),
      onSome: () =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const pendingHooks: PendingHooks = [];

              const result = yield* entered(async (signal) => {
                const [{ adapter }, storage] = await Promise.all([
                  instance.$context,
                  getCurrentDBAdapterAsyncLocalStorage(),
                ]);

                return await storage.run(
                  {
                    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
                    adapter: adapter as DBTransactionAdapter,
                    pendingHooks,
                    isTransactionActive: true,
                  },
                  async () => await call(signal)
                );
              });

              for (const hook of pendingHooks) {
                yield* sql.afterCommit(
                  Effect.orDie(
                    entered(async () => {
                      await (Predicate.isFunction(hook) ? hook() : hook.run());
                    })
                  )
                );
              }

              return result;
            })
          )
          .pipe(
            Effect.catchTag("SqlError", (cause) => Effect.fail(failed(cause)))
          ),
    })
  );
};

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
  /** The session cookie's name in this deployment, as Better Auth resolves it, `__Secure-` first over HTTPS. */
  readonly cookie: string;
}

type Endpoint = (context?: unknown) => Promise<unknown>;

const make = <A extends Instance>(instance: A) =>
  Effect.gen(function* () {
    const { authCookies } = yield* Effect.tryPromise({
      try: async () => await instance.$context,
      catch: failed,
    });

    return {
      instance,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      api: Object.fromEntries(
        Object.entries(instance.api).map(([name, endpoint]) => [
          name,
          (context?: unknown) =>
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            called(instance, async () => await (endpoint as Endpoint)(context)),
        ])
      ) as Api<A>,
      cookie: authCookies.sessionToken.name,
    } satisfies Auth<A>;
  });

const planned = Effect.fnUntraced(function* (instance: Instance) {
  const { options } = instance;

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

  const migrations = yield* called(
    instance,
    async () => await getMigrations(options, { throwOnUnsafe: false })
  );

  const problems = [...migrations.schemaProblems, ...migrations.unsafeChanges];

  if (problems.length > 0) {
    return yield* new SchemaDrift({ problems });
  }

  return migrations;
});

const migrate = (instance: Instance) =>
  Effect.flatMap(planned(instance), (migrations) =>
    called(instance, async () => {
      await migrations.runMigrations();
    })
  );

const pending = (instance: Instance) =>
  Effect.flatMap(planned(instance), (migrations) =>
    migrations.toBeCreated.length +
      migrations.toBeAdded.length +
      migrations.toBeAddedIndexes.length ===
    0
      ? Effect.succeed("")
      : called(instance, async () => await migrations.compileMigrations())
  );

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
   * - A `modelName` naming a schema, such as `core.members`, is never found, so it plans to create every such table again: name the tables bare and give Postgres the schema with `database: { ...(yield* BetterAuth.database), schemaName: "core" }`.
   */
  readonly migrate: Effect.Effect<void, BetterAuthError | SchemaDrift, Self>;
  /**
   * The SQL `migrate` would run now, empty when Better Auth's tables are current, failing with
   * `SchemaDrift` as `migrate` does: to review a plugin's or an upgrade's schema change before it
   * runs, or to fail startup on one, `Effect.filterOrFail(Auth.pending, (sql) => sql === "", …)`,
   * leaving the change to a migration of the application's own.
   *
   * **Gotchas**
   *
   * - Over an adapter other than `BetterAuth.database` it dies, as `migrate` does.
   */
  readonly pending: Effect.Effect<string, BetterAuthError | SchemaDrift, Self>;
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
      migrate: Tag.use(({ instance: auth }) => migrate(auth)),
      pending: Tag.use(({ instance: auth }) => pending(auth)),
      routes: (options?: {
        readonly paths?: ReadonlyArray<`/${string}`> | undefined;
      }) =>
        Layer.unwrap(
          Tag.useSync(({ instance: auth }) => {
            const base = (auth.options.basePath ?? "/api/auth").replace(
              /^\/+/u,
              ""
            );

            const handle = HttpServerRequest.HttpServerRequest.pipe(
              Effect.flatMap((request) =>
                Effect.mapError(
                  HttpServerRequest.toWeb(request),
                  (reason) => new HttpServerError.HttpServerError({ reason })
                )
              ),
              Effect.flatMap((request) =>
                Effect.orDie(
                  called(
                    auth,
                    async (signal) =>
                      await auth.handler(new Request(request, { signal }))
                  )
                )
              ),
              Effect.map((response) => HttpServerResponse.fromWeb(response))
            );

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

/**
 * A callback's refusal, which Better Auth answers 403 with this `code` and `message`, such as a
 * `databaseHooks.user.create.before` refusing a sign-up, which then saves no user.
 */
export class HookRefusal extends Data.TaggedError("HookRefusal")<{
  readonly code: string;
  readonly message: string;
}> {}

/** What `callback` yields: turns a function returning an Effect into the one returning a Promise that Better Auth calls. */
export type Run<R> = <Args extends readonly unknown[], A>(
  callback: (...args: Args) => Effect.Effect<A, HookRefusal, R>
) => (...args: Args) => Promise<A>;

/**
 * Yields `run`, which writes a Better Auth callback, such as a database hook, an email sender or a
 * plugin's callback, as an Effect needing `R`: yield it in the Effect `Service` builds the instance
 * with. The Effect runs with the services the instance was built with, overlaid with the caller's
 * own when Better Auth calls it during a call `Service`'s `api`, `routes` or `layer` makes, such as
 * the request's.
 *
 * **Gotchas**
 *
 * - It fails only with `HookRefusal`, a 403 to the caller: an Effect that dies is logged and reported to the `ErrorReporter`s it runs with, and Better Auth fails the call as it fails it for any thrown error, such as sign-up's 422 `FAILED_TO_CREATE_USER`.
 * - It runs in the layer's scope, not the request's: one Better Auth does not await, under `advanced.backgroundTasks`, outlives the request and is interrupted when the layer ends.
 * - A call to `instance.api` itself, rather than `Service`'s `api`, carries no caller: its callbacks get the build's services alone.
 */
export const callback = <R = never>(): Effect.Effect<
  Run<R>,
  never,
  R | Scope.Scope
> =>
  Effect.gen(function* () {
    const built = yield* Effect.context<R>();
    const scope = yield* Effect.scope;

    return <Args extends readonly unknown[], A>(
      run: (...args: Args) => Effect.Effect<A, HookRefusal, R>
    ) =>
      async (...args: Args) => {
        const caller = await callerOf();

        const exit = await Effect.runPromiseExitWith(
          Context.merge(built, caller)
        )(
          run(...args).pipe(
            Effect.tapCause((cause) =>
              Cause.hasDies(cause)
                ? Effect.andThen(
                    Effect.logError(cause),
                    ErrorReporter.report(cause)
                  )
                : Effect.void
            ),
            Effect.forkIn(scope),
            Effect.flatMap(Fiber.join)
          )
        );

        if (Exit.isSuccess(exit)) {
          return exit.value;
        }

        const refusal = Cause.findErrorOption(exit.cause);

        throw Option.isSome(refusal)
          ? new APIError("FORBIDDEN", {
              code: refusal.value.code,
              message: refusal.value.message,
            })
          : Cause.squash(exit.cause);
      };
  });

/** What `lookup` resolves: the session, or `null`, and the headers to answer with, such as a renewed cookie. */
export interface Lookup<L> {
  readonly headers?: Headers | undefined;
  readonly response: L | null;
}

/** What `layer` takes besides the descriptor, the service and the identity rule. */
export interface LayerOptions<A extends Instance, L> {
  /**
   * How a request becomes what `identity` takes, replacing `getSession({ headers, returnHeaders: true })`,
   * such as `accessToken`: a `null` response, or an `APIError` below 500, refuses the caller; any
   * other failure is `Action.Unavailable`.
   *
   * **Gotchas**
   *
   * - Its `request` carries no body, and of the headers only the one carrying the credential the descriptor chose, such as `cookie` or `authorization`: the body stays the action's to read, and no other credential reaches Better Auth.
   */
  readonly lookup?: (auth: A, request: Request) => Promise<Lookup<L>>;
}

/** What `accessToken` takes. */
export interface AccessTokenOptions {
  /** The resource the token must be issued for, its `aud`: the endpoint's public URL, the one `protectedResource` publishes. */
  readonly resource: string;
}

/**
 * A `lookup` for OAuth access tokens the instance issued for `resource`, through `jwt()` with
 * `@better-auth/oauth-provider` or `@better-auth/mcp`, in place of a session: `identity` takes the
 * token's claims, `sub` its user. Better Auth's resource client verifies the token, with the
 * issuer and keys it reads from the instance, its type `at+jwt` and its audience `resource`.
 *
 * **Gotchas**
 *
 * - It needs `@better-auth/oauth-provider` installed, which `@better-auth/mcp` depends on: without it, every call is `Action.Unavailable`.
 * - A session cookie, a session token or an API key is refused: serve the endpoint signing in with OAuth, such as an MCP endpoint, with a descriptor of its own.
 */
export const accessToken =
  ({ resource }: AccessTokenOptions) =>
  async (auth: Instance, request: Request): Promise<Lookup<JWTPayload>> => {
    const { oauthProviderResourceClient } =
      await import("@better-auth/oauth-provider/resource-client");

    return {
      response: await oauthProviderResourceClient(auth)
        .getActions()
        .verifyAccessTokenRequest(request, {
          verifyOptions: { audience: resource, typ: "at+jwt" },
        }),
    };
  };

type Published<
  Name extends string,
  I,
  Id,
  S extends Authentication.Any["security"],
  E extends Action.Errors,
  P extends Authentication.LayerOptions<unknown, unknown>["protectedResource"],
> = Omit<
  NonNullable<
    Parameters<
      typeof Authentication.layer<Name, I, Id, S, E, never, never, never, P>
    >[2]
  >,
  "cookie"
>;

type GetSession = (context: {
  readonly headers: Headers;
  readonly returnHeaders: true;
}) => Promise<Lookup<never>>;

const defaultLookup = async (auth: Instance, request: Request) => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const getSession = auth.api["getSession"] as GetSession;

  return await getSession({ headers: request.headers, returnHeaders: true });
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

const isScheme = (
  security: Authentication.Any["security"]
): security is HttpApiSecurity.HttpApiSecurity =>
  Predicate.hasProperty(security, "_tag");

const carrierOf = (scheme: HttpApiSecurity.HttpApiSecurity) => {
  if (scheme._tag !== "ApiKey") {
    return "authorization";
  }

  return scheme.in === "header" ? scheme.key : scheme.in;
};

const withChosenAlone = (
  security: Authentication.Any["security"],
  presented: unknown,
  request: Request
) => {
  const chosen = isScheme(security)
    ? security
    : Object.entries(security).find(
        ([name]) =>
          Predicate.hasProperty(presented, "scheme") &&
          presented.scheme === name
      )?.[1];

  const carrier = chosen === undefined ? undefined : carrierOf(chosen);
  const value = carrier === undefined ? null : request.headers.get(carrier);

  return new Request(request.url, {
    method: request.method,
    headers:
      carrier === undefined || value === null ? {} : { [carrier]: value },
    signal: request.signal,
  });
};

/**
 * The provider of `descriptor`, from Better Auth: each request's headers go to the `service`'s
 * instance, whose plugins decide which credential, a cookie, a `bearer()` token or an API key in
 * the header its API key plugin reads, `x-api-key` by default, resolves the session, and
 * `identity` turns that session into the caller, or refuses it. The cookies Better Auth answers
 * with, such as a renewed session's, reach the response. A lookup failing for any reason but the
 * credential, such as the database, is `Action.Unavailable`, a 503. The descriptor's cookie
 * scheme is read under the name the instance gives its session cookie, `__Secure-` first over
 * HTTPS, so one descriptor serves the server and its clients.
 *
 * **Gotchas**
 *
 * - Better Auth sees the request with only the header carrying the credential the descriptor chose, the first of its schemes the request presents, a cookie scheme's being the whole `cookie` header: a descriptor without a cookie scheme never signs a browser's cookie in, and a token whose signature fails is refused, never falling back to a cookie sent with it.
 * - A cookie Better Auth renews never reaches an `ActionRpc` client, as `Authentication.Verify` says.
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
  descriptor: Authentication.Descriptor<I, Id, S, Name, E>,
  service: ServiceClass<Self, SId, A, SE, SR>,
  identity: (
    session: NoInfer<L>
  ) => Effect.Effect<
    NoInfer<Id>,
    Action.Refusal | Action.Unavailable | E[number]["Type"],
    R
  >,
  options?: LayerOptions<A, L> & Published<Name, I, Id, S, E, P>
) => {
  const lookup = options?.lookup ?? defaultLookup;

  return Authentication.layer<
    Name,
    I,
    Id,
    S,
    E,
    R | HttpServerRequest.HttpServerRequest,
    never,
    Self,
    P,
    Effect.Effect<string, never, Self>
  >(
    descriptor,
    Effect.gen(function* () {
      const { instance } = yield* service;

      return (presented: unknown) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;

          const web = yield* HttpServerRequest.toWeb(request).pipe(
            Effect.mapError(() => new Action.Unauthenticated())
          );

          const found = yield* called(
            instance,
            async () =>
              await lookup(
                instance,
                withChosenAlone(descriptor.security, presented, web)
              )
          ).pipe(
            Effect.mapError(({ reason }) =>
              reason._tag === "Refused"
                ? new Action.Unauthenticated()
                : new Action.Unavailable()
            )
          );

          yield* forward(found.headers);

          if (found.response === null) {
            return yield* new Action.Unauthenticated();
          }

          return yield* identity(found.response);
        });
    }),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    {
      ...options,
      cookie: Effect.map(service, ({ cookie }) => cookie),
    } as Parameters<
      typeof Authentication.layer<
        Name,
        I,
        Id,
        S,
        E,
        never,
        never,
        never,
        P,
        Effect.Effect<string, never, Self>
      >
    >[2]
  );
};
