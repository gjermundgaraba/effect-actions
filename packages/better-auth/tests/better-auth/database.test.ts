import { PgliteClient } from "@effect/sql-pglite";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Testing from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { betterAuth } from "better-auth";
import { Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";

import { sqliteApp } from "../support/app.js";

const { Auth } = sqliteApp;

const created: string[] = [];

class Schemed extends BetterAuth.Service<Schemed>()(
  "test/Schemed",
  Effect.map(BetterAuth.database, (database) =>
    betterAuth({
      baseURL: "http://localhost",
      secret: "a-test-secret-of-at-least-32-characters",
      emailAndPassword: { enabled: true },
      logger: { disabled: true },
      database: { ...database, schemaName: "auth" },
      databaseHooks: {
        user: {
          create: {
            after: async (user) => {
              created.push(user.email);
            },
          },
        },
      },
    })
  )
) {}

it.effect(
  "migrates into Postgres's schemaName, and runs no after hook of a sign-up the caller rolls back",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { api } = yield* Schemed;

      expect(yield* Schemed.pending).toStrictEqual(Option.none());

      const reason = yield* sql
        .withTransaction(
          Effect.andThen(
            api(
              async (endpoints) =>
                await endpoints.signUpEmail({
                  body: {
                    email: "ada@example.com",
                    password: "a-long-password",
                    name: "Ada",
                  },
                })
            ),
            Effect.fail("the sign-up is refused")
          )
        )
        .pipe(Effect.flip);

      expect(reason).toBe("the sign-up is refused");
      expect(yield* sql`SELECT id FROM auth.user`).toStrictEqual([]);
      expect(created).toStrictEqual([]);
    }).pipe(
      Effect.provide(
        Layer.effectDiscard(Schemed.migrate).pipe(
          Layer.provideMerge(Schemed.layer),
          Layer.provideMerge(PgliteClient.layer())
        )
      )
    ),
  { timeout: 15_000 }
);

class Separate extends BetterAuth.Service<Separate>()(
  "test/Separate",
  Effect.map(BetterAuth.database, (database) =>
    betterAuth({
      baseURL: "http://localhost",
      secret: "a-test-secret-of-at-least-32-characters",
      emailAndPassword: { enabled: true },
      logger: { disabled: true },
      database,
    })
  )
) {}

it.effect(
  "keeps an instance built on its own SqlClient there when the caller holds the application's",
  () =>
    Effect.gen(function* () {
      const { api } = yield* Separate;
      const application = yield* SqlClient.SqlClient;

      yield* application.withTransaction(
        api(
          async (endpoints) =>
            await endpoints.signUpEmail({
              body: {
                email: "ada@example.com",
                password: "a-long-password",
                name: "Ada",
              },
            })
        )
      );

      expect(
        yield* application`SELECT name FROM sqlite_master WHERE type = 'table'`
      ).toStrictEqual([]);
      expect(
        (yield* api(
          async (endpoints) =>
            await endpoints.signInEmail({
              body: { email: "ada@example.com", password: "a-long-password" },
            })
        )).user.email
      ).toBe("ada@example.com");
    }).pipe(
      Effect.provide(
        Layer.merge(
          Layer.effectDiscard(Separate.migrate).pipe(
            Layer.provideMerge(Separate.layer),
            Layer.provide(SqliteClient.layer({ filename: ":memory:" }))
          ),
          SqliteClient.layer({ filename: ":memory:" })
        )
      )
    )
);

describe("Service.migrate", () => {
  const tables = SqlClient.SqlClient.use(
    (sql) =>
      sql<{
        readonly name: string;
      }>`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`
  );

  it.effect(
    "creates Better Auth's tables on a fresh database, the SQL pending named before",
    () =>
      Effect.gen(function* () {
        const before = yield* Auth.pending.pipe(Effect.provide(Auth.layer));

        expect(Option.getOrThrow(before)).toContain('create table "session"');
        expect((yield* tables).map(({ name }) => name)).toStrictEqual([]);

        yield* Auth.migrate.pipe(Effect.provide(Auth.layer));

        expect(
          yield* Auth.pending.pipe(Effect.provide(Auth.layer))
        ).toStrictEqual(Option.none());

        expect((yield* tables).map(({ name }) => name)).toStrictEqual([
          "account",
          "session",
          "user",
          "verification",
        ]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
  );

  class Indexed extends BetterAuth.Service<Indexed>()(
    "test/Indexed",
    Effect.map(BetterAuth.database, (database) =>
      betterAuth({
        baseURL: "http://localhost",
        secret: "a-test-secret-of-at-least-32-characters",
        logger: { disabled: true },
        plugins: [
          {
            id: "indexed",
            schema: {
              session: {
                fields: {},
                indexes: [
                  { name: "session_expiry", fields: ["userId", "expiresAt"] },
                ],
              },
            },
          },
        ],
        database,
      })
    )
  ) {}

  it.effect("reports a new plugin index on an existing table as pending", () =>
    Effect.gen(function* () {
      yield* Auth.migrate.pipe(Effect.provide(Auth.layer));

      const pending = yield* Indexed.pending.pipe(
        Effect.provide(Indexed.layer)
      );

      expect(Option.getOrThrow(pending)).toContain(
        'create index "session_expiry"'
      );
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

const welcomed: string[] = [];

class Audited extends BetterAuth.Service<Audited>()(
  "test/Audited",
  Effect.gen(function* () {
    const run = yield* BetterAuth.callback<SqlClient.SqlClient>();
    const database = yield* BetterAuth.database;

    return betterAuth({
      baseURL: "http://localhost/login",
      secret: "a-test-secret-of-at-least-32-characters",
      emailAndPassword: { enabled: true },
      logger: { disabled: true },
      database,
      databaseHooks: {
        user: {
          create: {
            before: run((user: { readonly email: string }) =>
              SqlClient.SqlClient.use(
                (sql) => sql`INSERT INTO audit (email) VALUES (${user.email})`
              ).pipe(Effect.orDie, Effect.as(true))
            ),
            after: async (user: { readonly email: string }) => {
              welcomed.push(user.email);
            },
          },
        },
        account: {
          create: {
            before: run(() =>
              Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;

                const [last] = yield* sql<{
                  readonly email: string;
                }>`SELECT email FROM audit ORDER BY rowid DESC LIMIT 1`.pipe(
                  Effect.orDie
                );

                if (last?.email.startsWith("refused") === true) {
                  return yield* new BetterAuth.HookRefusal({
                    code: "REFUSED",
                    message: "This sign-up is refused",
                  });
                }

                return true;
              })
            ),
          },
        },
      },
    });
  })
) {}

const signUp = (email: string) =>
  HttpClient.execute(
    HttpClientRequest.post("/login/sign-up/email").pipe(
      HttpClientRequest.setHeader("origin", "http://localhost"),
      HttpClientRequest.bodyJsonUnsafe({
        email,
        password: "a-long-password",
        name: "Ada",
      })
    )
  );

describe("hooks on BetterAuth.database", () => {
  const audited = SqlClient.SqlClient.use((sql) =>
    Effect.map(
      sql<{ readonly email: string }>`SELECT email FROM audit ORDER BY email`,
      (rows) => rows.map(({ email }) => email)
    )
  );

  const served = CoreTesting.layer(Audited.routes).pipe(
    Layer.provideMerge(Layer.effectDiscard(Audited.migrate)),
    Layer.provideMerge(Audited.layer),
    Layer.provideMerge(
      Layer.effectDiscard(
        SqlClient.SqlClient.use((sql) => sql`CREATE TABLE audit (email TEXT)`)
      )
    ),
    Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))
  );

  it.effect(
    "serves the base URL path and rolls back a sign-up a later hook refuses",
    () =>
      Effect.gen(function* () {
        expect((yield* signUp("ada@example.com")).status).toBe(200);
        expect((yield* signUp("refused@example.com")).status).toBe(403);

        expect(yield* audited).toStrictEqual(["ada@example.com"]);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "writes in the caller's transaction through api, rolled back with it",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Audited;

        const reason = yield* sql
          .withTransaction(
            Effect.andThen(
              api(
                async (endpoints) =>
                  await endpoints.signUpEmail({
                    body: {
                      email: "mae@example.com",
                      password: "a-long-password",
                      name: "Ada",
                    },
                  })
              ),
              Effect.fail("the caller rolls back")
            )
          )
          .pipe(Effect.flip);

        expect(reason).toBe("the caller rolls back");
        expect(yield* audited).toStrictEqual([]);
        expect(yield* sql`SELECT id FROM user`).toStrictEqual([]);
        expect(welcomed).not.toContain("mae@example.com");
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "runs an after hook of a call through api once the caller's transaction commits",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Audited;

        const during = yield* sql.withTransaction(
          Effect.andThen(
            api(
              async (endpoints) =>
                await endpoints.signUpEmail({
                  body: {
                    email: "lin@example.com",
                    password: "a-long-password",
                    name: "Lin",
                  },
                })
            ),
            Effect.sync(() => [...welcomed])
          )
        );

        expect(during).not.toContain("lin@example.com");
        expect(welcomed).toContain("lin@example.com");
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "rolls back a call through api a hook refuses, inside a caller's transaction that commits",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Audited;

        yield* sql.withTransaction(
          Effect.flip(
            api(
              async (endpoints) =>
                await endpoints.signUpEmail({
                  body: {
                    email: "refused@example.com",
                    password: "a-long-password",
                    name: "Ada",
                  },
                })
            )
          )
        );

        expect(yield* audited).toStrictEqual([]);
        expect(yield* sql`SELECT id FROM user`).toStrictEqual([]);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "rolls back a refused sign-up returned as a Response when the outer transaction commits",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Audited;
        const email = "refused-response@example.com";

        const response = yield* sql.withTransaction(
          api(
            async (endpoints) =>
              await endpoints.signUpEmail({
                asResponse: true,
                body: { email, password: "a-long-password", name: "Ada" },
              })
          )
        );

        expect(response.status).toBe(403);
        expect({
          users: yield* sql`SELECT email FROM user`,
          audit: yield* audited,
          welcomed: welcomed.includes(email),
        }).toStrictEqual({ users: [], audit: [], welcomed: false });
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "refuses to serve an HTTP sign-up in an outer transaction before writing or sending a welcome",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const email = "nested-route@example.com";

        const transaction = HttpRouter.middleware((run) =>
          sql.withTransaction(run)
        );

        const response = yield* signUp(email).pipe(
          Effect.provide(
            CoreTesting.layer(
              Audited.routes.pipe(Layer.provide(transaction.layer))
            )
          )
        );

        expect(response.status).toBe(500);
        expect(yield* audited).toStrictEqual([]);
        expect(yield* sql`SELECT email FROM user`).toStrictEqual([]);
        expect(welcomed).not.toContain(email);
      }).pipe(Effect.provide(served))
  );

  it.effect(
    "signs in a test user and reads it through the adapter in the caller's transaction",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { api } = yield* Audited;
        const email = "rollback@example.com";

        const result = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const { user } = yield* Testing.signedIn(Audited, { email });

              const found = yield* api(
                async (_, context) =>
                  await context.internalAdapter.findUserById(user.id)
              );

              expect(found?.email).toBe(email);

              return yield* Effect.fail("rollback");
            })
          )
          .pipe(Effect.flip);

        expect(result).toBe("rollback");
        expect(yield* sql`SELECT email FROM user`).toStrictEqual([]);
      }).pipe(Effect.provide(served))
  );
});
