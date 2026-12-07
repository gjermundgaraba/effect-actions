# BetterAuth failures

Search for a fragment of the message without quotes.

- `Property 'test' does not exist` or `$context` not assignable at `Testing.signedIn`: the instance does not run `testUtils()`; add the plugin to the instance the test serves.
- `BetterAuthError` with `reason` `Unavailable` when `Service.layer` builds: Better Auth's `$context` failed, such as a missing secret or an unreachable database.
