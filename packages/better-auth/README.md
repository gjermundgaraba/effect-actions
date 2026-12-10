# effect-actions-better-auth

`@gjermundgaraba/effect-actions-better-auth` protects [effect-actions](https://github.com/gjermundgaraba/effect-actions)' surfaces, `ActionHttp`, `ActionMcp`, `ActionRpc` and `protect`, with any Better Auth instance: the application writes one rule, how what a credential resolves to becomes its identity, and each scheme of the descriptor resolves through Better Auth's `getSession`, its plugins deciding which credential signs the caller in, or a lookup of its own, such as an OAuth access token's, so one binding serves a web app's session cookie and an OAuth client's token. Better Auth can keep its tables in the application's own database, through the `SqlClient` the application uses, inside its transactions. It is not yet published.

```sh
pnpm add @gjermundgaraba/effect-actions @gjermundgaraba/effect-actions-better-auth better-auth effect@~4.2.0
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
