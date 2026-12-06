import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";

import { sqliteApp } from "../support/app.js";

const { Auth, served } = sqliteApp;

describe("BetterAuth.database on SQLite", () => {
  it.effect(
    "rolls a sign-up back with the application's insert in the caller's transaction",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Auth;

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
        expect(yield* sql`SELECT id FROM user`).toStrictEqual([]);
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
    "fails with SchemaDrift naming a required column Better Auth never writes, and migrates nothing",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        yield* sql`CREATE TABLE user (id TEXT PRIMARY KEY, nickname TEXT NOT NULL)`;

        const drift = yield* Auth.migrate.pipe(
          Effect.provide(Auth.layer),
          Effect.flip
        );

        expect(drift._tag).toBe("SchemaDrift");
        expect(drift.message).toContain(
          'Column "nickname" on table "user" is required'
        );
        expect((yield* tables).map(({ name }) => name)).toStrictEqual(["user"]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
  );
});
