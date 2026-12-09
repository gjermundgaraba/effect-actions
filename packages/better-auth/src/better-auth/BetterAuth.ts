import type { AuthContext } from "@better-auth/core";
import { getCurrentDBAdapterAsyncLocalStorage } from "@better-auth/core/context";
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
  Record,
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
  readonly $context: Promise<unknown>;
  readonly $Infer: { readonly Session: unknown };
}

/**
 * Why a Better Auth call failed: it refused the call, below 500, or it could not answer now, such
 * as its database failing or its 429 rate limit, which a caller waits out and tries again.
 */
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
 * status and error code, or could not answer now, such as its database failing or its rate limit.
 */
export class BetterAuthError extends Data.TaggedError("BetterAuthError")<{
  readonly reason: Reason;
}> {
  override get message(): string {
    const { reason } = this;

    return reason._tag === "Refused"
      ? `Better Auth refused the call with ${reason.status}${reason.code === undefined ? "" : ` ${reason.code}`}: ${reason.message}`
      : "Better Auth could not answer the call: try again later";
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
  if (isAPIError(cause) && cause.statusCode < 500 && cause.statusCode !== 429) {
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
  context: AuthContext,
  call: (signal: AbortSignal) => Promise<A>
): Effect.Effect<A, BetterAuthError> => {
  const { database } = context.options;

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
                const storage = await getCurrentDBAdapterAsyncLocalStorage();

                return await storage.run(
                  {
                    adapter: context.adapter,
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
          .pipe(Effect.catchTag("SqlError", failed)),
    })
  );
};

/** The session `getSession` resolves for the instance `A`, its plugins' fields included. */
export type SessionOf<A extends Instance> = A["$Infer"]["Session"];

/** What a `Service` holds: the instance, its context and its `api` calls as Effects. */
export interface Auth<A extends Instance> {
  /** The instance itself, for what `api` does not cover. */
  readonly instance: A;
  /** The instance's awaited `$context`, Better Auth's `AuthContext`, such as its `internalAdapter` or `authCookies`. */
  readonly context: AuthContext;
  /**
   * Calls the instance's `api` as an Effect in the caller's context and transaction, such as
   * `api((endpoints) => endpoints.getSession({ headers }))`, typed as Better Auth types the call.
   */
  readonly api: <B>(
    call: (endpoints: A["api"]) => Promise<B>
  ) => Effect.Effect<B, BetterAuthError>;
}

const make = <A extends Instance>(instance: A) =>
  Effect.gen(function* () {
    const context = yield* Effect.tryPromise({
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      try: async () => (await instance.$context) as AuthContext,
      catch: failed,
    });

    return {
      instance,
      context,
      api: <B>(call: (endpoints: A["api"]) => Promise<B>) =>
        called(context, async () => await call(instance.api)),
    } satisfies Auth<A>;
  });

interface Held {
  readonly instance: Instance;
  readonly context: AuthContext;
}

const planned = Effect.fnUntraced(function* ({ instance, context }: Held) {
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
    context,
    async () => await getMigrations(options, { throwOnUnsafe: false })
  );

  const problems = [...migrations.schemaProblems, ...migrations.unsafeChanges];

  if (problems.length > 0) {
    return yield* new SchemaDrift({ problems });
  }

  return migrations;
});

const migrate = (auth: Held) =>
  Effect.flatMap(planned(auth), (migrations) =>
    called(auth.context, async () => {
      await migrations.runMigrations();
    })
  );

const pending = (auth: Held) =>
  Effect.flatMap(planned(auth), (migrations) =>
    Effect.map(
      called(auth.context, async () => await migrations.compileMigrations()),
      Option.liftPredicate((sql) => sql !== ";")
    )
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
   * The SQL `migrate` would run now, `None` when Better Auth's tables are current, failing with
   * `SchemaDrift` as `migrate` does: to review a plugin's or an upgrade's schema change before it
   * runs, or to fail startup on one, `Effect.filterOrFail(Auth.pending, Option.isNone, …)`,
   * leaving the change to a migration of the application's own.
   *
   * **Gotchas**
   *
   * - Over an adapter other than `BetterAuth.database` it dies, as `migrate` does.
   */
  readonly pending: Effect.Effect<
    Option.Option<string>,
    BetterAuthError | SchemaDrift,
    Self
  >;
  /** Native routes serving Better Auth's own endpoints, everything under its `basePath`, `/api/auth` when left out. */
  readonly routes: Layer.Layer<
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
 * it takes the instance, never its options. `Auth.layer` builds it; `Auth.routes` serves Better
 * Auth's own endpoints, such as sign-in; `layer` protects actions with it.
 * Guide: `docs/BetterAuth.md` in this package; in an application: `examples/better-auth-notes/src/platform/better-auth.ts`.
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
      migrate: Tag.use(migrate),
      pending: Tag.use(pending),
      routes: Layer.unwrap(
        Tag.useSync(({ instance: auth, context }) => {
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
                  context,
                  async (signal) =>
                    await auth.handler(new Request(request, { signal }))
                )
              )
            ),
            Effect.map((response) => HttpServerResponse.fromWeb(response))
          );

          return HttpRouter.add("*", `/${base}/*`, handle);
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
   * How a request becomes what `identity` takes, replacing
   * `getSession({ request, headers: request.headers, asResponse: false, returnHeaders: true })`,
   * such as `accessToken`: a `null` response, or an `APIError` below 500, refuses the caller; any
   * other failure is `Action.Unavailable`.
   *
   * **Gotchas**
   *
   * - Its `request` carries no body, and of the headers only the one carrying the credential the descriptor chose, such as `cookie` or `authorization`: the body stays the action's to read, and no other credential reaches Better Auth; pass `request`, not only its headers, to an `auth.api` call, or an instance with a dynamic `baseURL: { allowedHosts }` fails every lookup.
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
  async (
    auth: Instance & {
      readonly $context: Promise<{ readonly baseURL: string }>;
    },
    request: Request
  ): Promise<Lookup<JWTPayload>> => {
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
  readonly request: Request;
  readonly headers: Headers;
  readonly asResponse: false;
  readonly returnHeaders: true;
}) => Promise<Lookup<never>>;

const defaultLookup = async (auth: Instance, request: Request) => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const getSession = auth.api["getSession"] as GetSession;

  return await getSession({
    request,
    headers: request.headers,
    asResponse: false,
    returnHeaders: true,
  });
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

const carrierOf = (scheme: HttpApiSecurity.HttpApiSecurity, name: string) => {
  if (scheme._tag !== "ApiKey") {
    return "authorization";
  }

  if (scheme.in === "query") {
    throw new Error(
      `BetterAuth.layer reads a credential from a header or a cookie, never the query: declare the API key scheme "${name}" in a header (HttpApiSecurity.apiKey({ in: "header", key }))`
    );
  }

  return scheme.in === "header" ? scheme.key.toLowerCase() : "cookie";
};

const withChosenAlone = (carrier: string, request: Request) =>
  new Request(request.url, {
    method: request.method,
    headers: [...request.headers].filter(([name]) => name === carrier),
    signal: request.signal,
  });

/**
 * The provider of `descriptor`, from Better Auth: each request's headers go to the `service`'s
 * instance, whose plugins decide which credential, a cookie, a `bearer()` token or an API key in
 * the header its API key plugin reads, `x-api-key` by default, resolves the session, and
 * `identity` turns that session into the caller, or refuses it. The cookies Better Auth answers
 * with, such as a renewed session's, reach the response. A lookup failing for any reason but the
 * credential, such as the database or a 429 rate limit, is `Action.Unavailable`, a 503. The
 * descriptor's cookie scheme is read under the name the instance gives its session cookie,
 * `__Secure-` first over HTTPS, so one descriptor serves the server and its clients.
 *
 * **Gotchas**
 *
 * - Better Auth sees the request with only the header carrying the credential the descriptor chose, the first of its schemes the request presents, a cookie scheme's being the whole `cookie` header: a descriptor without a cookie scheme never signs a browser's cookie in, and a token whose signature fails is refused, never falling back to a cookie sent with it.
 * - A descriptor with an API key scheme in the query throws when `layer` is called: Better Auth reads no credential from the query.
 * - A cookie Better Auth renews never reaches an `ActionRpc` client, as `Authentication.Verify` says.
 * - `apiKey()` rate-limits each key to 10 requests a day unless its `rateLimit` option says otherwise, so a key's 11th call that day is `Action.Unavailable`: the plugin writes the limit onto each key as it creates it, so a changed `rateLimit` reaches only keys created after, and `rateLimit: { enabled: false }` lifts it for every key.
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

  const carriers = Record.map<
    keyof S & string,
    HttpApiSecurity.HttpApiSecurity,
    string
  >(descriptor.security, carrierOf);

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
      const { instance, context } = yield* service;

      return ({ scheme }: { readonly scheme: keyof S & string }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;

          const web = yield* HttpServerRequest.toWeb(request).pipe(
            Effect.mapError(() => new Action.Unauthenticated())
          );

          const found = yield* called(
            context,
            async () =>
              await lookup(instance, withChosenAlone(carriers[scheme], web))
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
      cookie: Effect.map(
        service,
        ({ context }) => context.authCookies.sessionToken.name
      ),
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
