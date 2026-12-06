import { apiKey } from "@better-auth/api-key";
import { SqliteClient } from "@effect/sql-sqlite-node";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer, organization, testUtils } from "better-auth/plugins";
import type { TestHelpers } from "better-auth/plugins";
import { Context, Effect, Layer, Schema } from "effect";
import type { Scope } from "effect";
import { SqlClient } from "effect/sql";

export class CurrentUser extends Context.Service<
  CurrentUser,
  { readonly id: string; readonly email: string }
>()("test/CurrentUser") {}

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});

const shared = {
  baseURL: "http://localhost",
  secret: "a-test-secret-of-at-least-32-characters",
  emailAndPassword: { enabled: true },
  session: { updateAge: 0 },
  logger: { disabled: true },
};

const failing = { database: false };

const memoryDatabase = () => {
  let sessions: unknown[] = [];

  return memoryAdapter(
    Object.defineProperty({}, "session", {
      enumerable: true,
      get: () => {
        if (failing.database) {
          throw new Error("The database is unreachable");
        }

        return sessions;
      },
      set: (rows: unknown[]) => {
        sessions = rows;
      },
    })
  );
};

const memory = () =>
  betterAuth({ ...shared, database: memoryDatabase(), plugins: [testUtils()] });

const plugged = () =>
  betterAuth({
    ...shared,
    database: memoryDatabase(),
    plugins: [
      organization(),
      apiKey({ enableSessionForAPIKeys: true }),
      bearer(),
      testUtils(),
    ],
  });

export interface Signed {
  readonly user: { readonly id: string; readonly email: string };
}

export type Tested = BetterAuth.Instance & {
  readonly $Infer: { readonly Session: Signed };
  readonly $context: Promise<{ readonly test: TestHelpers }>;
};

type Breaking = Effect.Effect<void, never, Scope.Scope | SqlClient.SqlClient>;

const memoryBreaking: Breaking = Effect.acquireRelease(
  Effect.sync(() => {
    failing.database = true;
  }),
  () =>
    Effect.sync(() => {
      failing.database = false;
    })
);

export const app = <A extends Tested>(
  name: string,
  instance: A | Effect.Effect<A, never, SqlClient.SqlClient>,
  sqlBreaking?: Breaking
) => {
  class Auth extends BetterAuth.Service<Auth>()(`test/${name}`, instance) {}

  const Login = Authentication.make(`test.${name}`, CurrentUser, {
    security: Contract.credentials({
      cookie: BetterAuth.sessionCookie({ options: shared }),
    }),
    error: Contract.Unavailable,
    principal: (user) => user.id,
  });

  const Http = ActionHttp.make([WhoAmI], { authentication: Login });

  const routes = Layer.mergeAll(
    ActionHttp.layer(Http, [
      Action.implement(WhoAmI, () => CurrentUser.useSync((user) => user), {
        authorize: Action.allowAll,
      }),
    ]),
    Auth.routes()
  ).pipe(
    Layer.provide(
      BetterAuth.layer(Login, Auth, ({ user }) =>
        Effect.succeed({ id: user.id, email: user.email })
      )
    ),
    Layer.provideMerge(Auth.layer)
  );

  const served = CoreTesting.layer(routes).pipe(
    Layer.provideMerge(
      sqlBreaking === undefined
        ? Auth.layer
        : Layer.effectDiscard(Auth.migrate).pipe(Layer.provideMerge(Auth.layer))
    ),
    Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))
  );

  return { Auth, Http, served, breaking: sqlBreaking ?? memoryBreaking };
};

export const memoryApp = app("Memory", memory());

export const pluggedInstance = plugged();

export const pluggedApp = app("Plugged", pluggedInstance);

export const sqliteApp = app(
  "Sqlite",
  Effect.map(BetterAuth.database, (database) =>
    betterAuth({ ...shared, database, plugins: [testUtils()] })
  ),
  SqlClient.SqlClient.use((sql) => sql`DROP TABLE session`).pipe(Effect.orDie)
);
