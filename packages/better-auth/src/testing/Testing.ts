import type { TestCookie, TestHelpers } from "better-auth/plugins";
import { Effect } from "effect";

import { BetterAuthError } from "../better-auth/BetterAuth.js";
import type { Instance, ServiceClass } from "../better-auth/BetterAuth.js";

type TestedInstance = Instance & {
  readonly $context: Promise<{ readonly test: TestHelpers }>;
};

/** A user `signedIn` made, and the credentials their session travels as. */
export interface SignedIn {
  /** The user saved, with the fields given. */
  readonly user: { readonly id: string; readonly email: string };
  /** A `Cookie` header holding the session cookie, for `HttpClientRequest.setHeaders`. */
  readonly headers: Headers;
  /** The session cookie, as a browser would hold it. */
  readonly cookies: readonly TestCookie[];
  /** The session token, which `bearer()` takes as a Bearer token. */
  readonly token: string;
}

/**
 * Saves a user with `email` and any other `fields`, and opens a session for them through Better
 * Auth's `testUtils()` plugin, which the service's instance must run, checked by type: give a
 * client its `headers`, or its `token` as a Bearer token, in `transformClient`.
 *
 * **Gotchas**
 *
 * - Better Auth reads the wall clock, not Effect's `TestClock`: moving the `TestClock` past a session's expiry leaves it valid.
 * - `testUtils()` writes to the instance's own database: build the instance a test uses with it, never the one a deployment serves.
 */
export const signedIn = <
  Self,
  Id extends string,
  A extends TestedInstance,
  E,
  R,
>(
  service: ServiceClass<Self, Id, A, E, R>,
  fields: { readonly email: string } & Parameters<TestHelpers["createUser"]>[0]
): Effect.Effect<SignedIn, BetterAuthError, Self> =>
  service.use(({ instance }) =>
    Effect.tryPromise({
      try: async () => {
        const { test } = await instance.$context;
        const user = await test.saveUser(test.createUser(fields));

        const { headers, cookies, token } = await test.login({
          userId: user.id,
        });

        return { user, headers, cookies, token };
      },
      catch: (cause) =>
        new BetterAuthError({ reason: { _tag: "Unavailable", cause } }),
    })
  );
