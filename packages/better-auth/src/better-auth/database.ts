import { kyselyAdapter } from "@better-auth/kysely-adapter";
import type { KyselyDatabaseType } from "@better-auth/kysely-adapter";
import { Data, Deferred, Effect, Fiber, Predicate, Schema } from "effect";
import type { Context } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";
import {
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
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
  Dialect,
  Driver,
  QueryResult,
} from "kysely";

import { callerOf } from "./caller.js";

const dialects = {
  sqlite: [SqliteAdapter, SqliteQueryCompiler, SqliteIntrospector],
  postgres: [PostgresAdapter, PostgresQueryCompiler, PostgresIntrospector],
  mysql: [MysqlAdapter, MysqlQueryCompiler, MysqlIntrospector],
} as const;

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
  await Effect.runPromise(
    Effect.catchTag(Fiber.join(fiber), "RolledBack", () => Effect.void)
  );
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
      const open: Open = { context: (await callerOf()) ?? build };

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
    },
    commitTransaction: async (connection) => {
      await end(opened.get(connection), true);
    },
    rollbackTransaction: async (connection) => {
      await end(opened.get(connection), false);
    },
  };
};

const kyselyOf = (
  type: keyof typeof dialects,
  build: Context.Context<SqlClient.SqlClient>
) => {
  const [Adapter, Compiler, Introspector] = dialects[type];

  const dialect: Dialect = {
    createAdapter: () => new Adapter(),
    createDriver: () => driver(build),
    createQueryCompiler: () => new Compiler(),
    createIntrospector: (db) => new Introspector(db),
  };

  return new Kysely<unknown>({ dialect });
};

const migrating = new WeakMap<
  WeakKey,
  { readonly db: Kysely<unknown>; readonly type: KyselyDatabaseType }
>();

/** The Kysely Better Auth's migrations read for the adapter `database` built, if it built `adapter`. */
export const migratingOf = (adapter: unknown) =>
  Predicate.isObject(adapter) || Predicate.isFunction(adapter)
    ? migrating.get(adapter)
    : undefined;

/**
 * A Better Auth adapter on the application's own `SqlClient`, SQLite, Postgres or MySQL, the one
 * `Stored` and the application's tables use: `betterAuth({ database: yield* BetterAuth.database, … })`.
 * A call through `Service`'s `api` runs its queries on the caller's fiber, so inside
 * `sql.withTransaction` they join that transaction and roll back with it.
 *
 * **Gotchas**
 *
 * - A call on `instance.api` directly, Better Auth's own routes and its callbacks run their queries outside the caller's transaction, on the context `database` was built in: on SQLite, `instance.api` called inside `sql.withTransaction` waits forever for the connection that transaction holds.
 * - It carries the caller through Better Auth's `AsyncLocalStorage`: on a runtime without one, every query runs on the context `database` was built in, outside the caller's transaction.
 * - The `SqlClient`'s name transforms do not apply: Better Auth names its own columns.
 */
export const database = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const build = yield* Effect.context<SqlClient.SqlClient>();

  const type = sql.onDialectOrElse({
    sqlite: () => "sqlite" as const,
    pg: () => "postgres" as const,
    mysql: () => "mysql" as const,
    orElse: () => undefined,
  });

  if (type === undefined) {
    return yield* Effect.die(
      new Error(
        `BetterAuth.database runs on SQLite, Postgres or MySQL, not on the SqlClient of driver "${sql.driver}"`
      )
    );
  }

  const db = kyselyOf(type, build);
  const adapter = kyselyAdapter(db, { type, transaction: true });

  migrating.set(adapter, { db, type });

  return adapter;
});
