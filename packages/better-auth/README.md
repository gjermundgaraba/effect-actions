# effect-actions-better-auth

Use [effect-actions](https://github.com/gjermundgaraba/effect-actions) with Better Auth on HTTP, MCP, RPC and custom routes. Map a session or an OAuth access token to your application's identity once. Better Auth can share your SQLite or Postgres database and join your Effect transactions.

```sh
pnpm add @gjermundgaraba/effect-actions @gjermundgaraba/effect-actions-better-auth better-auth@~1.7.29 @better-auth/core@~1.7.29 effect@~4.2.0
```

```ts
class Auth extends BetterAuth.Service<Auth>()(
  "app/Auth",
  Effect.map(BetterAuth.database, (database) => betterAuth({ database, … }))
) {}

const migrated = Layer.effectDiscard(Auth.migrate);

const authenticate = BetterAuth.layer(Login, Auth, ({ found: { user } }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
```

Its pages are in [docs/](docs/README.md), with an example, [better-auth-notes](examples/better-auth-notes/). In a project that installs it, both are in `node_modules/@gjermundgaraba/effect-actions-better-auth/`.

MIT licensed.
