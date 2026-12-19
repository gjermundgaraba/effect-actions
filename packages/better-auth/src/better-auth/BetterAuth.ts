import type { AuthContext } from "@better-auth/core";
import { getCurrentDBAdapterAsyncLocalStorage } from "@better-auth/core/context";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import type { BetterAuthOptions } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import {
  Cause,
  Context,
  Data,
  Effect,
  ErrorReporter,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Record,
  Redacted,
} from "effect";
import type { Scope } from "effect";
import {
  Cookies,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { HttpServerError } from "effect/http";
import type { HttpApiSecurity } from "effect/http-api";

import { callerOf, withCaller } from "./caller.js";
import { SqlDialect } from "./database.js";
import { routes } from "./routes.js";
import type { Handler, Selection } from "./routes.js";

export { database } from "./database.js";

/** A Better Auth instance, as `betterAuth(options)` returns it, whatever its options and plugins. */
export interface Instance {
  readonly handler: (request: Request) => Promise<Response>;
  readonly api: {
    readonly [endpoint: string]: (context: never) => Promise<unknown>;
  };
  readonly options: BetterAuthOptions;
  readonly $context: Promise<{ readonly baseURL: string }>;
  readonly $Infer: { readonly Session: unknown };
}

/**
 * The service classifies an `APIError` below 500 as `Refused`, except for 429. Rate limits,
 * server errors and other failures such as a database outage are `Unavailable`.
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

const entered = <A>(call: () => Promise<A>) =>
  Effect.contextWith((context: Context.Context<never>) =>
    Effect.tryPromise({
      try: async () => await withCaller(context, call),
      catch: failed,
    })
  );

type PendingHooks = Parameters<
  Awaited<ReturnType<typeof getCurrentDBAdapterAsyncLocalStorage>>["run"]
>[0]["pendingHooks"];

const sqlOf = ({ options: { database } }: AuthContext) =>
  Predicate.hasProperty(database, "dialect") &&
  database.dialect instanceof SqlDialect
    ? database.dialect.sql
    : undefined;

const called = <A>(
  context: AuthContext,
  sql: SqlDialect["sql"] | undefined,
  call: () => Promise<A>
): Effect.Effect<A, BetterAuthError> =>
  Effect.gen(function* () {
    if (sql === undefined) {
      return yield* entered(call);
    }

    const transaction = yield* Effect.serviceOption(sql.transactionService);

    if (Option.isNone(transaction)) {
      return yield* entered(call);
    }

    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const pendingHooks: PendingHooks = [];

          const result = yield* entered(async () => {
            const storage = await getCurrentDBAdapterAsyncLocalStorage();

            return await storage.run(
              {
                adapter: context.adapter,
                pendingHooks,
                isTransactionActive: true,
              },
              call
            );
          });

          if (result instanceof Response && result.status >= 400) {
            return yield* Effect.fail({
              _tag: "FailedResponse" as const,
              result,
            });
          }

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
        Effect.catchTags({
          SqlError: failed,
          FailedResponse: ({ result }) => Effect.succeed(result),
        })
      );
  });

const lookedUpKeys = new WeakMap<Request, string>();

/**
 * Reads an API key only from the request `layer`'s lookup builds, never from a header a client
 * sends: give it to `apiKey()` as `customAPIKeyGetter`, with `enableSessionForAPIKeys: true`, so
 * a key is a session to the actions' lookup alone and never to Better Auth's own endpoints, such
 * as `/api-key/create`, whether reached through `routes`, `api` or the instance's `handler`.
 */
export const apiKeyGetter = (context: {
  readonly request?: Request | undefined;
}): string | null =>
  context.request === undefined
    ? null
    : (lookedUpKeys.get(context.request) ?? null);

/** The session `getSession` resolves for the instance `A`, its plugins' fields included. */
export type SessionOf<A extends Instance> = A["$Infer"]["Session"];

const http = Symbol("effect-actions-better-auth/http");

/** The instance and its calls in the context of the calling Effect. */
export interface Auth<A extends Instance> {
  /** The instance itself, for what `api` does not cover. */
  readonly instance: A;
  /**
   * Serves one request through Better Auth. Use `routesFor` to select whole endpoints or pass
   * this handler to `HttpRouter.add` to narrow a route to one method or callback provider.
   *
   * **Gotchas**
   *
   * - With `BetterAuth.database`, serving HTTP inside a transaction on the same client dies before dispatch. Better Auth's HTTP handler runs after hooks independently of that transaction. Use `api` inside a transaction.
   * - An OAuth server also needs its metadata route at `/.well-known/oauth-authorization-server` followed by the issuer's path.
   */
  readonly handler: Handler;
  readonly [http]: {
    readonly routes: ReturnType<typeof routes>;
    readonly sessionCookie: string;
  };
  /**
   * Calls the instance's endpoints or adapter in the caller's context and transaction, as in
   * `api((endpoints) => endpoints.getSession({ headers }))` or
   * `api((_, context) => context.internalAdapter.deleteUserSessions(id))`.
   *
   * **Gotchas**
   *
   * - Return the endpoint result directly. A rejected promise or a returned `Response` with status 400 or above rolls back the call's savepoint and discards its hooks. The response is returned intact. Catching the rejection or consuming the response inside the callback hides the failure.
   */
  readonly api: <B>(
    call: (endpoints: A["api"], context: AuthContext) => Promise<B>
  ) => Effect.Effect<B, BetterAuthError>;
}

const handlerOf = (
  instance: Instance,
  sql: SqlDialect["sql"] | undefined
): Handler =>
  Effect.contextWith((caller) => {
    if (
      sql !== undefined &&
      Context.getOrUndefined(caller, sql.transactionService) !== undefined
    ) {
      return Effect.die(
        new Error(
          "Better Auth's HTTP handler runs after hooks before an outer transaction commits. Mount it outside sql.withTransaction or call the endpoint through api."
        )
      );
    }

    return HttpEffect.fromWebHandler(
      async (request) =>
        await withCaller(caller, async () => await instance.handler(request))
    );
  });

const make = <A extends Instance>(instance: A) =>
  Effect.gen(function* () {
    const context = yield* Effect.tryPromise({
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      try: async () => (await instance.$context) as AuthContext,
      catch: failed,
    });

    const sql = sqlOf(context);

    const handler = handlerOf(instance, sql);

    return {
      instance,
      handler,
      [http]: {
        routes: routes(context, instance.options, handler),
        sessionCookie: context.authCookies.sessionToken.name,
      },
      api: <B>(
        call: (endpoints: A["api"], context: AuthContext) => Promise<B>
      ) => called(context, sql, async () => await call(instance.api, context)),
    } satisfies Auth<A>;
  });

const planned = Effect.fnUntraced(function* ({
  instance,
  api,
}: Auth<Instance>) {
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

  const migrations = yield* api(
    async () => await getMigrations(options, { throwOnUnsafe: false })
  );

  const problems = [...migrations.schemaProblems, ...migrations.unsafeChanges];

  if (problems.length > 0) {
    return yield* new SchemaDrift({ problems });
  }

  return migrations;
});

const migrate = (auth: Auth<Instance>) =>
  Effect.flatMap(planned(auth), (migrations) =>
    auth.api(async () => {
      await migrations.runMigrations();
    })
  );

const pending = (auth: Auth<Instance>) =>
  Effect.flatMap(planned(auth), (migrations) =>
    Effect.map(
      auth.api(async () => await migrations.compileMigrations()),
      Option.liftPredicate((sql) => sql !== ";")
    )
  );

type Routes<Self> = Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpRouter.Request<"Error", HttpServerError.HttpServerError>
  | Self
>;

/** What `Service` returns: a `Context.Service` class with the layer building it and its routes. */
export type ServiceClass<
  Self,
  Id extends string,
  A extends Instance,
  E,
  R,
> = Context.ServiceClass<Self, Id, Auth<A>> & {
  /**
   * Builds the instance and awaits its `$context`. A rejected context fails the build with
   * `BetterAuthError`.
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
  /**
   * Mounts `handler` for every endpoint of the instance and its plugins under Better Auth's
   * resolved base URL path, plus the OAuth authorization server's metadata at the root.
   * A request-dependent host uses `basePath`, which defaults to `/api/auth`.
   *
   * **Gotchas**
   *
   * - This includes endpoints such as `update-user`, `unlink-account` and `get-access-token`. Use `routesFor` to choose which endpoints to serve.
   * - The same transaction restriction as `handler` applies.
   */
  readonly routes: Routes<Self>;
  /**
   * Mounts the selected Better Auth endpoints, including plugins, at their configured paths
   * with every method they declare. For example, `Auth.routesFor({ signInSocial: true,
   * callbackOAuth: true, error: true, signOut: true })` includes GET and POST callbacks for every provider.
   * Selecting `oauth2Authorize` also serves the authorization server's discovery document.
   *
   * **Gotchas**
   *
   * - Use paths both routers understand, such as `/callback/:id`. For plugin patterns such as `/assets/**` or `/assets/:path+`, mount `handler` on the corresponding Effect route and check which other endpoints it can reach.
   * - Discovery advertises the provider's full configuration. Select the endpoints it advertises.
   * - Better Auth's types can include pathless server functions such as `setPassword`. Selecting one fails when the layer builds.
   * - An overlap with an unselected endpoint fails the build. Mount a narrower path with `handler` instead.
   * - The same transaction restriction as `handler` applies.
   */
  readonly routesFor: (selection: Selection<A["options"]>) => Routes<Self>;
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
      routesFor: (selection: Selection<A["options"]>) =>
        HttpRouter.addAll(Tag.useSync((auth) => auth[http].routes(selection))),
      routes: HttpRouter.addAll(
        Tag.useSync((auth) => auth[http].routes("all"))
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
  Effect.map(
    FiberSet.makeRuntimePromise<R>(),
    (runPromise) =>
      <Args extends readonly unknown[], A>(
        run: (...args: Args) => Effect.Effect<A, HookRefusal, R>
      ) =>
      async (...args: Args) =>
        await runPromise(
          run(...args).pipe(
            Effect.tapCauseIf(Cause.hasDies, (cause) =>
              Effect.andThen(
                Effect.logError(cause),
                ErrorReporter.report(cause)
              )
            ),
            Effect.mapError(
              (refusal) =>
                new APIError("FORBIDDEN", {
                  code: refusal.code,
                  message: refusal.message,
                })
            ),
            Effect.provideContext(await callerOf())
          )
        )
  );

/** What a lookup resolves: what `identity` takes, such as the session or a token's claims, or `null`, and the headers to answer with, such as a renewed cookie. */
export interface Lookup<L> {
  readonly headers?: Headers | undefined;
  readonly response: L | null;
}

/**
 * What a `lookup` builds once the layer builds: how a request becomes what `identity` takes, and
 * the OAuth protected resource to publish beside it, if any.
 */
export interface Resolver<
  L,
  Q extends Authentication.ProtectedResource | undefined = undefined,
> {
  /**
   * Resolves a request for `identity`. A `null` response or a `Refused` error (see `Reason`)
   * becomes `Action.Unauthenticated`. Other failures, including 429, become `Action.Unavailable`.
   *
   * **Gotchas**
   *
   * - The lookup receives a bodyless request with the full `cookie` header, the `authorization` header or no headers for a header API key. Pass that same `request` to `auth.api`. Passing only its headers breaks dynamic `baseURL: { allowedHosts }` resolution and loses the API key.
   * - For a header API key, read it with `apiKeyGetter({ request })`.
   */
  readonly resolve: (request: Request) => Promise<Lookup<L>>;
  /** The OAuth protected resource to publish: its rules are on `Authentication.LayerOptions`. */
  readonly protectedResource?: Q;
}

/** What `layer` takes besides the descriptor, the service and the identity rule. */
export interface LayerOptions<Ls> {
  /**
   * A lookup per scheme of the descriptor, by its name, each building its `Resolver` from the
   * instance once, as the layer builds, such as `{ bearer: OAuth.accessToken({ resource }) }`; a
   * scheme with no entry keeps the one calling
   * `getSession({ request, headers: request.headers, asResponse: false, returnHeaders: true })`.
   * The layer publishes the protected resource of the first entry that builds one.
   * When the map or an entry is optional, `found` includes the session type for that scheme.
   */
  readonly lookup?: Ls;
}

type Lookups<A extends Instance, S> = {
  readonly [K in keyof S]?: (
    auth: A
  ) => Effect.Effect<
    Resolver<unknown, Authentication.ProtectedResource | undefined>
  >;
};

type PropertyOf<T, K> = T extends unknown
  ? K extends keyof T
    ? T[K]
    : undefined
  : never;

type OnlyKeys<T, K> = {
  readonly [P in Exclude<T extends unknown ? keyof T : never, K>]: never;
};

type ProviderOptions<
  A extends Instance,
  S extends Authentication.Any["security"],
  O,
  P extends Authentication.ProtectedResource | undefined,
> = LayerOptions<Lookups<A, S> & OnlyKeys<PropertyOf<O, "lookup">, keyof S>> &
  Authentication.LayerOptions<S, P> &
  OnlyKeys<O, "lookup" | "protectedResource">;

type EntryOf<F> = F extends (
  auth: never
) => Effect.Effect<
  Resolver<
    infer L,
    infer Q extends Authentication.ProtectedResource | undefined
  >
>
  ? { readonly found: L; readonly published: Q }
  : never;

type FoundOf<A extends Instance, F> =
  | EntryOf<F>["found"]
  | (undefined extends F ? SessionOf<A> : never);

type PublishedOf<Ls> = {
  [K in keyof Ls]-?: EntryOf<Ls[K]>["published"];
}[keyof Ls];

/** What `identity` takes: the name of the scheme the request chose, and what its lookup found. */
export type Resolved<A extends Instance, S, Ls> = {
  readonly [K in keyof S & string]: {
    readonly scheme: K;
    readonly found: FoundOf<A, PropertyOf<Ls, K>>;
  };
}[keyof S & string];

type GetSession = (context: {
  readonly request: Request;
  readonly headers: Headers;
  readonly asResponse: false;
  readonly returnHeaders: true;
}) => Promise<Lookup<never>>;

const defaultLookup = (auth: Instance): Resolver<never> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const getSession = auth.api["getSession"] as GetSession;

  return {
    resolve: async (request: Request) =>
      await getSession({
        request,
        headers: request.headers,
        asResponse: false,
        returnHeaders: true,
      }),
  };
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

const carrierOf = (
  scheme: HttpApiSecurity.HttpApiSecurity,
  name: string
): string | undefined => {
  if (scheme._tag !== "ApiKey") {
    return "authorization";
  }

  if (scheme.in === "query") {
    throw new Error(
      `BetterAuth.layer reads a credential from a header or a cookie, never the query: declare the API key scheme "${name}" in a header (HttpApiSecurity.apiKey({ in: "header", key: "${scheme.key}" }))`
    );
  }

  return scheme.in === "header" ? undefined : "cookie";
};

const withChosenAlone = (
  carrier: string | undefined,
  credential: unknown,
  request: Request
) => {
  const chosen = new Request(request.url, {
    method: request.method,
    headers: [...request.headers].filter(([name]) => name === carrier),
    signal: request.signal,
  });

  if (carrier === undefined && Redacted.isRedacted(credential)) {
    lookedUpKeys.set(chosen, String(Redacted.value(credential)));
  }

  return chosen;
};

/**
 * The provider of `descriptor`, from Better Auth: each request's headers go to the `service`'s
 * instance, whose plugins decide which credential, a cookie, a `bearer()` token or an API key in
 * a header its `apiKey()` plugin reads, resolves the session, or the
 * scheme's `lookup` entry resolves what it reads, such as an access token's claims, and `identity`
 * turns what was found, under the name of the scheme the request chose, into the caller, or refuses it. The cookies Better Auth answers
 * with, such as a renewed session's, reach the response. A lookup failing for any reason but the
 * credential, such as the database or a 429 rate limit, is `Action.Unavailable`, a 503. The
 * descriptor's cookie schemes are read under the name the instance gives its session cookie,
 * `__Secure-` first over HTTPS, as `Authentication.LayerOptions.keys`, so one descriptor serves
 * the server and its clients.
 *
 * **Gotchas**
 *
 * - Better Auth sees the request with only the header carrying the credential the descriptor chose, the first of its schemes the request presents, a cookie scheme's being the whole `cookie` header and an API key's none, as `apiKeyGetter` reads it: a descriptor without a cookie scheme never signs a browser's cookie in, and a token whose signature fails is refused, never falling back to a cookie sent with it.
 * - An API key reaches Better Auth only through `apiKeyGetter`: give `apiKey()` `customAPIKeyGetter: BetterAuth.apiKeyGetter`, with `enableSessionForAPIKeys: true`, or every key is refused with a 401.
 * - A descriptor with an API key scheme in the query throws when `layer` is called: Better Auth reads no credential from the query.
 * - The cookies Better Auth answers the lookup with reach the response before `identity` runs, so a caller `identity` refuses, such as for its origin or its membership, still has its session renewed and gets the renewed cookie.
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
  const O extends
    | (LayerOptions<Lookups<A, S>> & Authentication.LayerOptions<S>)
    | undefined = undefined,
  P extends Authentication.ProtectedResource | undefined = undefined,
>(
  descriptor: Authentication.Descriptor<I, Id, S, Name, E>,
  service: ServiceClass<Self, SId, A, SE, SR>,
  identity: (
    resolved: NoInfer<Resolved<A, S, PropertyOf<O, "lookup">>>
  ) => Effect.Effect<
    NoInfer<Id>,
    Action.Refusal | Action.Unavailable | E[number]["Type"],
    R
  >,
  ...[options]: [] | [options: O & (ProviderOptions<A, S, O, P> | undefined)]
) => {
  const lookups: Lookups<A, S> = options?.lookup ?? {};

  const carriers = Record.map<
    keyof S & string,
    HttpApiSecurity.HttpApiSecurity,
    string | undefined
  >(descriptor.security, carrierOf);

  const sessions = Record.filter(
    descriptor.security,
    (scheme) => scheme._tag === "ApiKey" && scheme.in === "cookie"
  );

  return Authentication.layer(
    descriptor,
    Effect.gen(function* () {
      const {
        instance,
        api,
        [http]: { sessionCookie },
      } = yield* service;

      const resolvers = new Map<
        string,
        Resolver<unknown, Authentication.ProtectedResource | undefined>
      >();

      for (const [scheme, lookup] of Object.entries(lookups)) {
        if (lookup !== undefined) {
          const resolver = yield* lookup(instance);
          resolvers.set(scheme, resolver);
        }
      }

      const fallback = defaultLookup(instance);

      const protectedResource = [...resolvers.values()].find(
        (resolver) => resolver.protectedResource !== undefined
      )?.protectedResource;

      const verify = ({
        scheme,
        credential,
      }: {
        readonly scheme: keyof S & string;
        readonly credential: unknown;
      }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;

          const web = yield* HttpServerRequest.toWeb(request).pipe(
            Effect.mapError(() => new Action.Unauthenticated())
          );

          const found = yield* api(
            async () =>
              await (resolvers.get(scheme) ?? fallback).resolve(
                withChosenAlone(carriers[scheme], credential, web)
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

          return yield* identity({ scheme, found: found.response });
        });

      const built: Authentication.Built<
        Id,
        S,
        R | HttpServerRequest.HttpServerRequest,
        E[number]["Type"],
        PublishedOf<NonNullable<PropertyOf<O, "lookup">>>
      > = {
        verify,
        keys: Record.map(sessions, () => sessionCookie),
        protectedResource,
      };

      return built;
    }),
    options
  );
};
