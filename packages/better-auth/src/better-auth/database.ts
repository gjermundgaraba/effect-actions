import { Context, Data, Deferred, Effect, Fiber, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";
import {
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";
import type {
  CompiledQuery,
  DatabaseConnection,
  DatabaseIntrospector,
  Dialect,
  DialectAdapter,
  Driver,
  Kysely,
  QueryCompiler,
  QueryResult,
} from "kysely";

import { callerOf, setCaller } from "./caller.js";

const Count = Schema.Union([Schema.Finite, Schema.BigInt]);

const Raw = Schema.Union([
  Schema.Array(Schema.Unknown),
  Schema.Struct({
    rows: Schema.optional(Schema.Array(Schema.Unknown)),
    changes: Schema.optional(Count),
    affectedRows: Schema.optional(Count),
    rowCount: Schema.optional(Schema.NullOr(Count)),
    lastInsertRowid: Schema.optional(Count),
    insertId: Schema.optional(Count),
  }),
]);

const resultOf = (raw: typeof Raw.Type): QueryResult<unknown> => {
  if (!("length" in raw)) {
    const affected = raw.changes ?? raw.affectedRows ?? raw.rowCount;
    const inserted = raw.lastInsertRowid ?? raw.insertId;

    return {
      rows: [...(raw.rows ?? [])],
      ...(affected === undefined || affected === null
        ? {}
        : { numAffectedRows: BigInt(affected) }),
      ...(inserted === undefined ? {} : { insertId: BigInt(inserted) }),
    };
  }

  return { rows: [...raw] };
};

class RolledBack extends Data.TaggedError("RolledBack") {}

interface Open {
  context: Context.Context<SqlClient.SqlClient>;
  readonly caller: Context.Context<never>;
  transaction?: {
    readonly commits: Deferred.Deferred<boolean>;
    readonly fiber: Fiber.Fiber<void, RolledBack | SqlError.SqlError>;
  };
}

const end = async (open: Open | undefined, commit: boolean) => {
  if (open?.transaction === undefined) {
    return;
  }

  const { commits, fiber } = open.transaction;

  Deferred.doneUnsafe(commits, Effect.succeed(commit));

  try {
    await Effect.runPromise(
      Effect.catchTag(Fiber.join(fiber), "RolledBack", () => Effect.void)
    );
  } finally {
    await setCaller(open.caller);
  }
};

const driver = (build: Context.Context<SqlClient.SqlClient>): Driver => {
  const opened = new WeakMap<DatabaseConnection, Open>();

  return {
    init: async () => {
      await Promise.resolve();
    },
    destroy: async () => {
      await Promise.resolve();
    },
    releaseConnection: async () => {
      await Promise.resolve();
    },
    acquireConnection: async () => {
      const caller = await callerOf();

      const open: Open = {
        context: Context.add(
          Context.merge(build, caller),
          SqlClient.SqlClient,
          Context.get(build, SqlClient.SqlClient)
        ),
        caller,
      };

      const connection: DatabaseConnection = {
        executeQuery: async <R>(query: CompiledQuery) => {
          const raw = await Effect.runPromiseWith(open.context)(
            SqlClient.SqlClient.use((sql) =>
              Effect.flatMap(
                sql.withoutTransforms().unsafe(query.sql, [...query.parameters])
                  .raw,
                Schema.decodeUnknownEffect(Raw)
              )
            )
          );

          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          return resultOf(raw) as QueryResult<R>;
        },
        streamQuery: () => {
          throw new Error("BetterAuth.database does not stream queries");
        },
      };

      opened.set(connection, open);

      return connection;
    },
    beginTransaction: async (connection) => {
      const open = opened.get(connection);

      if (open === undefined) {
        return;
      }

      const started =
        Deferred.makeUnsafe<Context.Context<SqlClient.SqlClient>>();

      const commits = Deferred.makeUnsafe<boolean>();

      const fiber = Effect.runForkWith(open.context)(
        SqlClient.SqlClient.use((sql) =>
          sql.withTransaction(
            Effect.gen(function* () {
              yield* Deferred.succeed(
                started,
                yield* Effect.context<SqlClient.SqlClient>()
              );

              if (!(yield* Deferred.await(commits))) {
                return yield* new RolledBack();
              }
            })
          )
        )
      );

      open.transaction = { commits, fiber };
      open.context = await Effect.runPromise(
        Effect.raceFirst(
          Deferred.await(started),
          Effect.andThen(Fiber.join(fiber), Effect.never)
        )
      );
      await setCaller(open.context);
    },
    commitTransaction: async (connection) => {
      await end(opened.get(connection), true);
    },
    rollbackTransaction: async (connection) => {
      await end(opened.get(connection), false);
    },
  };
};

export class SqlDialect implements Dialect {
  readonly sql: SqlClient.SqlClient;
  readonly #build: Context.Context<SqlClient.SqlClient>;
  readonly #adapter: DialectAdapter;
  readonly #compiler: QueryCompiler;
  readonly #Introspector: new (db: Kysely<unknown>) => DatabaseIntrospector;

  constructor(
    sql: SqlClient.SqlClient,
    build: Context.Context<SqlClient.SqlClient>,
    adapter: DialectAdapter,
    compiler: QueryCompiler,
    Introspector: new (db: Kysely<unknown>) => DatabaseIntrospector
  ) {
    this.sql = sql;
    this.#build = build;
    this.#adapter = adapter;
    this.#compiler = compiler;
    this.#Introspector = Introspector;
  }

  createAdapter() {
    return this.#adapter;
  }

  createDriver() {
    return driver(this.#build);
  }

  createQueryCompiler() {
    return this.#compiler;
  }

  createIntrospector(db: Kysely<unknown>) {
    return new this.#Introspector(db);
  }
}

/**
 * A Better Auth adapter on the application's own `SqlClient`, SQLite or Postgres, the one
 * `Stored` and the application's tables use: `betterAuth({ database: yield* BetterAuth.database, … })`.
 * Every call the package makes, through `Service`'s `api`, `routes`, `migrate` and `pending` and
 * `layer`'s lookup, runs its queries on the caller's context, so inside `sql.withTransaction` they
 * join that transaction and roll back with it, and a `callback` Better Auth runs inside its own
 * transaction, such as `databaseHooks.user.create.before`, joins that one. Such a call inside the
 * caller's transaction runs in a savepoint of it, and the hooks
 * Better Auth runs once its writes commit, such as `databaseHooks.*.after` and the verification
 * email at sign-up, run once the caller's transaction commits, and never when it rolls back.
 *
 * **Gotchas**
 *
 * - A call on `instance.api` directly, rather than `Service`'s `api`, runs its queries on the context `database` was built in, outside the caller's transaction: on SQLite, one called inside `sql.withTransaction` waits forever for the connection that transaction holds.
 * - It carries the caller through Better Auth's `AsyncLocalStorage`: on a runtime without one, every query runs on the context `database` was built in, outside the caller's transaction.
 * - The `SqlClient`'s name transforms do not apply: Better Auth names its own columns.
 * - An `after` hook that fails once the caller's transaction commits is logged, and fails no call: Better Auth's own transaction would fail the call with it, but this call has already answered, and the next hook still runs.
 */
export const database = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const build = yield* Effect.context<SqlClient.SqlClient>();

  const found = sql.onDialectOrElse({
    sqlite: () =>
      [
        "sqlite",
        new SqliteAdapter(),
        new SqliteQueryCompiler(),
        SqliteIntrospector,
      ] as const,
    pg: () =>
      [
        "postgres",
        new PostgresAdapter(),
        new PostgresQueryCompiler(),
        PostgresIntrospector,
      ] as const,
    orElse: () => undefined,
  });

  if (found === undefined) {
    return yield* Effect.die(
      new Error(
        `BetterAuth.database runs on SQLite or Postgres, not on the SqlClient of driver "${sql.driver}"`
      )
    );
  }

  const [type, adapter, compiler, Introspector] = found;

  const dialect = new SqlDialect(sql, build, adapter, compiler, Introspector);

  return { dialect, type, transaction: true } as const;
});
