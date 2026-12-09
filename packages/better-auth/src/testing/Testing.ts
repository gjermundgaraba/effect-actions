import { testUtils } from "better-auth/plugins";
import type { TestCookie, TestHelpers } from "better-auth/plugins";
import { Effect } from "effect";
import { Base64Url } from "effect/encoding";

import type {
  BetterAuthError,
  Instance,
  ServiceClass,
} from "../better-auth/BetterAuth.js";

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
  service.use(({ context }) =>
    Effect.promise(async () => {
      const { test } = testUtils().init(context).context;

      const user = await test.saveUser(test.createUser(fields));

      const { headers, cookies, token } = await test.login({
        userId: user.id,
      });

      return { user, headers, cookies, token };
    })
  );

interface OAuthProviderEndpoints {
  readonly adminCreateOAuthClient: (context: {
    readonly headers: Headers;
    readonly body: {
      readonly application_type: "native";
      readonly token_endpoint_auth_method: "none";
      readonly redirect_uris: string[];
      readonly skip_consent: true;
      readonly resources: string[];
    };
  }) => Promise<{ readonly client_id: string }>;
  readonly oauth2Authorize: (context: {
    readonly headers: Headers;
    readonly body: Record<string, never>;
    readonly query: {
      readonly response_type: "code";
      readonly client_id: string;
      readonly redirect_uri: string;
      readonly state: string;
      readonly code_challenge: string;
      readonly code_challenge_method: "S256";
      readonly resource: string;
    };
    readonly asResponse: true;
  }) => Promise<Response>;
  readonly oauth2Token: (context: {
    readonly body: {
      readonly grant_type: "authorization_code";
      readonly code: string;
      readonly redirect_uri: string;
      readonly client_id: string;
      readonly code_verifier: string;
      readonly resource: string;
    };
  }) => Promise<{ readonly access_token: string }>;
}

const redirectUri = "http://127.0.0.1/callback";
const verifier = "a-code-verifier-testing-sends-with-every-authorization";

/**
 * An access token `user` authorized for `resource`, as an MCP client gets one through OAuth:
 * registers a client for `resource` and runs the authorization code flow with PKCE through the
 * service's `api`, granting the scopes the client or the provider allows. Give a client the token
 * as a Bearer token in `transformClient`.
 *
 * **Gotchas**
 *
 * - A `resource` the provider's `resources` lacks fails with `BetterAuthError`, a 400, as the client registers: the instance issues tokens only for the resources it serves.
 */
export const accessToken = <
  Self,
  Id extends string,
  A extends Instance & { readonly api: OAuthProviderEndpoints },
  E,
  R,
>(
  service: ServiceClass<Self, Id, A, E, R>,
  user: SignedIn,
  { resource }: { readonly resource: string }
): Effect.Effect<string, BetterAuthError, Self> =>
  Effect.gen(function* () {
    const { api } = yield* service;

    const client = yield* api(
      async (endpoints) =>
        await endpoints.adminCreateOAuthClient({
          headers: user.headers,
          body: {
            application_type: "native",
            token_endpoint_auth_method: "none",
            redirect_uris: [redirectUri],
            skip_consent: true,
            resources: [resource],
          },
        })
    );

    const challenge = yield* Effect.promise(async () =>
      Base64Url.encode(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier)
          )
        )
      )
    );

    const authorized = yield* api(
      async (endpoints) =>
        await endpoints.oauth2Authorize({
          headers: user.headers,
          body: {},
          query: {
            response_type: "code",
            client_id: client.client_id,
            redirect_uri: redirectUri,
            state: "state",
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource,
          },
          asResponse: true,
        })
    );

    const code = new URL(
      authorized.headers.get("location") ?? ""
    ).searchParams.get("code");

    const { access_token } = yield* api(
      async (endpoints) =>
        await endpoints.oauth2Token({
          body: {
            grant_type: "authorization_code",
            code: code ?? "",
            redirect_uri: redirectUri,
            client_id: client.client_id,
            code_verifier: verifier,
            resource,
          },
        })
    );

    return access_token;
  });
