# effect-actions-better-auth

`@gjermundgaraba/effect-actions-better-auth` protects [effect-actions](https://github.com/gjermundgaraba/effect-actions)' surfaces, `ActionHttp`, `ActionMcp`, `ActionRpc` and `protect`, with any Better Auth instance: the application writes one rule, how a Better Auth session becomes its identity, and Better Auth's plugins decide which credential, a session cookie, a `bearer()` token or an API key, signs the caller in. Better Auth can keep its tables in the application's own database, through the `SqlClient` the application uses, inside its transactions. It is not yet published: its first release follows its callbacks.

```sh
pnpm add @gjermundgaraba/effect-actions @gjermundgaraba/effect-actions-better-auth better-auth effect@~4.2.0
```

```ts
class Auth extends BetterAuth.Service<Auth>()(
  "app/Auth",
  Effect.map(BetterAuth.database, (database) => betterAuth({ database, … }))
) {}

const migrated = Layer.effectDiscard(Auth.migrate);

const authenticate = BetterAuth.layer(Login, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
```

Its pages are in [docs/](docs/README.md), with an example, [better-auth-notes](examples/better-auth-notes/). In a project that installs it, both are in `node_modules/@gjermundgaraba/effect-actions-better-auth/`.

MIT licensed.
