# effect-actions-better-auth

`@gjermundgaraba/effect-actions-better-auth` serves effect-actions' authentication from a Better Auth instance. It adds three modules: `Contract`, browser-safe, the credentials Better Auth accepts as a record of schemes and the `Unavailable` error its descriptor declares; `BetterAuth`, the instance as a service with its own routes and migrations, its hooks written as Effects, an adapter on the application's `SqlClient`, and the provider of a descriptor, from a session or an OAuth access token; and `Testing`, a signed-in user for a test.

These pages cover what this package adds. Descriptors, providers and each surface are in the core package's docs, at `node_modules/@gjermundgaraba/effect-actions/docs/`: read its `docs/Authentication.md` first.

## Pages

| Read | When you need to |
| --- | --- |
| [BetterAuth.md](BetterAuth.md) | protect actions with any Better Auth instance, serve its own routes, keep its tables in the application's database, write its hooks as Effects, accept a cookie, a token or an API key, sign an MCP client in with OAuth, test as a signed-in user |
| [BetterAuth-failures.md](BetterAuth-failures.md) | find what Better Auth's, the compiler's or Effect's message means, and the fix |

Start from [better-auth-notes](../examples/better-auth-notes/), the one example. Import `Contract` as `@gjermundgaraba/effect-actions-better-auth/Contract`, `BetterAuth` as `@gjermundgaraba/effect-actions-better-auth/BetterAuth` and `Testing` as `@gjermundgaraba/effect-actions-better-auth/Testing`.
