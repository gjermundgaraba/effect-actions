import { apiKey } from "@better-auth/api-key";
import { PgliteClient } from "@effect/sql-pglite";
import { SqliteClient } from "@effect/sql-sqlite-node";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as CoreTesting from "@gjermundgaraba/effect-actions/Testing";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer, organization } from "better-auth/plugins";
import { Context, Effect, Layer, Schema } from "effect";
import type { Scope } from "effect";
import { HttpApiSecurity } from "effect/http-api";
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

const memory = () => betterAuth({ ...shared, database: memoryDatabase() });

const plugged = () =>
  betterAuth({
    ...shared,
    database: memoryDatabase(),
    plugins: [
      organization(),
      apiKey({ enableSessionForAPIKeys: true }),
      bearer(),
    ],
  });

export interface Signed {
  readonly user: { readonly id: string; readonly email: string };
}

export type Tested = BetterAuth.Instance & {
  readonly $Infer: { readonly Session: Signed };
};

const memoryBreaking: Effect.Effect<void, never, Scope.Scope> =
  Effect.acquireRelease(
    Effect.sync(() => {
      failing.database = true;
    }),
    () =>
      Effect.sync(() => {
        failing.database = false;
      })
  );

export const app = <A extends Tested, R = never>(
  name: string,
  instance: A | Effect.Effect<A, never, R>
) => {
  class Auth extends BetterAuth.Service<Auth>()(`test/${name}`, instance) {}

  const Login = Authentication.make(`test.${name}`, CurrentUser, {
    security: {
      session: HttpApiSecurity.apiKey({
        in: "cookie",
        key: "better-auth.session_token",
      }),
      bearer: HttpApiSecurity.bearer,
      key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
    },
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

  return { Auth, Http, routes };
};

const memoryServed = <A extends Tested>(name: string, instance: A) => {
  const { Auth, Http, routes } = app(name, instance);

  return {
    Auth,
    Http,
    served: CoreTesting.layer(routes).pipe(Layer.provideMerge(Auth.layer)),
    breaking: memoryBreaking,
  };
};

export const memoryApp = memoryServed("Memory", memory());

export const secureApp = memoryServed(
  "Secure",
  betterAuth({
    ...shared,
    advanced: { useSecureCookies: true },
    database: memoryDatabase(),
  })
);

export const dynamicApp = memoryServed(
  "Dynamic",
  betterAuth({
    ...shared,
    baseURL: { allowedHosts: ["localhost"] },
    database: memoryDatabase(),
  })
);

export const pluggedInstance = plugged();

export const pluggedApp = memoryServed("Plugged", pluggedInstance);

const onSql = <E>(
  name: string,
  client: Layer.Layer<SqlClient.SqlClient, E>
) => {
  const { Auth, Http, routes } = app(
    name,
    Effect.map(BetterAuth.database, (database) =>
      betterAuth({ ...shared, database })
    )
  );

  return {
    Auth,
    Http,
    served: CoreTesting.layer(routes).pipe(
      Layer.provideMerge(Layer.effectDiscard(Auth.migrate)),
      Layer.provideMerge(Auth.layer),
      Layer.provideMerge(client)
    ),
    breaking: SqlClient.SqlClient.use((sql) => sql`DROP TABLE session`).pipe(
      Effect.orDie
    ),
  };
};

export const sqliteApp = onSql(
  "Sqlite",
  SqliteClient.layer({ filename: ":memory:" })
);

export const postgresApp = onSql("Postgres", PgliteClient.layer());
