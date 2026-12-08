import type { AuthContext } from "@better-auth/core";
import { testUtils } from "better-auth/plugins";
import type { TestCookie, TestHelpers } from "better-auth/plugins";
import { Effect } from "effect";

import type { Instance, ServiceClass } from "../better-auth/BetterAuth.js";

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
 * Saves a user with `email` and any other `fields` in the service's instance's database, and opens
 * a session for them with Better Auth's `testUtils()` helpers, which the instance need not run:
 * give a client its `headers`, or its `token` as a Bearer token, in `transformClient`.
 *
 * **Gotchas**
 *
 * - Better Auth reads the wall clock, not Effect's `TestClock`: moving the `TestClock` past a session's expiry leaves it valid.
 */
export const signedIn = <Self, Id extends string, A extends Instance, E, R>(
  service: ServiceClass<Self, Id, A, E, R>,
  fields: { readonly email: string } & Parameters<TestHelpers["createUser"]>[0]
): Effect.Effect<SignedIn, never, Self> =>
  service.use(({ instance }) =>
    Effect.promise(async () => {
      const { test } = testUtils().init(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        (await instance.$context) as AuthContext
      ).context;

      const user = await test.saveUser(test.createUser(fields));

      const { headers, cookies, token } = await test.login({
        userId: user.id,
      });

      return { user, headers, cookies, token };
    })
  );
