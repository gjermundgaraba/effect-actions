# BetterAuth failures

Search for a fragment of the message without quotes.

- `a list holding Contract.Unavailable` at `BetterAuth.layer`: the descriptor's `error` does not declare `Contract.Unavailable`; add it, so a lookup Better Auth cannot answer is a 503.
- `reads the cookie … but Better Auth names its session cookie` when the layer builds: the server's descriptor names another cookie than the instance sets; build it with `Contract.credentials({ cookie: BetterAuth.sessionCookie(instance) })`.
- `Property 'test' does not exist` or `$context` not assignable at `Testing.signedIn`: the instance does not run `testUtils()`; add the plugin to the instance the test serves.
- `BetterAuthError` with `reason` `Unavailable` when `Service.layer` builds: Better Auth's `$context` failed, such as a missing secret or an unreachable database.
- `Only kysely adapter is supported for migrations`, or the process exits during `migrate`: it never does over `BetterAuth.database`; another adapter, such as Drizzle's or Prisma's, migrates with its own tool, and `migrate` dies naming that.
