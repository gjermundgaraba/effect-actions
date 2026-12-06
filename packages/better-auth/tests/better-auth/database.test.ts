import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";

import { postgresApp, sqliteApp } from "../support/app.js";

const { Auth } = sqliteApp;

describe.each([
  ["SQLite", sqliteApp],
  ["Postgres", postgresApp],
])("BetterAuth.database on %s", (_name, { Auth: Served, served }) => {
  it.effect(
    "rolls a sign-up back with the application's insert in the caller's transaction",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Served;

        yield* sql`CREATE TABLE note (id TEXT PRIMARY KEY)`;

        const exit = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* api.signUpEmail({
                body: {
                  email: "ada@example.com",
                  password: "a-long-password",
                  name: "Ada",
                },
              });
              yield* sql`INSERT INTO note (id) VALUES ('n1')`;

              return yield* Effect.fail("the note is refused");
            })
          )
          .pipe(Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* sql`SELECT id FROM ${sql("user")}`).toStrictEqual([]);
        expect(yield* sql`SELECT id FROM note`).toStrictEqual([]);
      }).pipe(Effect.provide(served))
  );
});

describe("Service.migrate", () => {
  const tables = SqlClient.SqlClient.use(
    (sql) =>
      sql<{
        readonly name: string;
      }>`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`
  );

  it.effect("creates Better Auth's tables on a fresh database", () =>
    Effect.gen(function* () {
      yield* Auth.migrate.pipe(Effect.provide(Auth.layer));

      expect((yield* tables).map(({ name }) => name)).toStrictEqual([
        "account",
        "session",
        "user",
        "verification",
      ]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
  );

  it.effect(
    "fails with SchemaDrift naming a column a table holding rows lacks, and one Better Auth never writes, and migrates nothing",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        yield* sql`CREATE TABLE user (id TEXT PRIMARY KEY, nickname TEXT NOT NULL)`;
        yield* sql`INSERT INTO user (id, nickname) VALUES ('u1', 'ada')`;

        const drift = yield* Auth.migrate.pipe(
          Effect.provide(Auth.layer),
          Effect.flip
        );

        expect(drift._tag).toBe("SchemaDrift");
        expect(drift.message).toContain(
          'Column "nickname" on table "user" is required'
        );
        expect(drift.message).toContain(
          'Cannot add required column "name" to populated table "user"'
        );
        expect((yield* tables).map(({ name }) => name)).toStrictEqual(["user"]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
  );
});
