import { Effect, Schema } from "effect";
import { HttpApiSecurity } from "effect/http-api";

/**
 * Better Auth could not tell who the caller is because it failed, such as its database being
 * unreachable, rather than the credential: a 503 a caller may try again later. `BetterAuth.layer`
 * fails with it, so a descriptor it serves declares it as its `error`.
 */
export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()(
  "BetterAuthUnavailable",
  {
    message: Schema.String.pipe(
      Schema.withConstructorDefault(
        Effect.succeed("Sign-in is unavailable: try again later.")
      )
    ),
  },
  { httpApiStatus: 503 }
) {}

/** What `credentials` takes: the name each credential travels under, or `false` to leave it out. */
export interface CredentialsOptions {
  /** The session cookie's name, `better-auth.session_token` when left out. */
  readonly cookie?: string | false | undefined;
  /** The header an API key travels in, `x-api-key` when left out. */
  readonly apiKeyHeader?: string | false | undefined;
}

type Session<O> = O extends { readonly cookie: false }
  ? unknown
  : { readonly session: HttpApiSecurity.ApiKey };

type Key<O> = O extends { readonly apiKeyHeader: false }
  ? unknown
  : { readonly key: HttpApiSecurity.ApiKey };

/** The record of schemes `credentials` returns for the options `O`. */
export type Credentials<O extends CredentialsOptions = CredentialsOptions> =
  Session<O> & { readonly token: HttpApiSecurity.Http } & Key<O>;

/**
 * The credentials Better Auth accepts, as a record of schemes for `Authentication.make`'s
 * `security`: the session cookie, `session`; a Bearer token, `token`, which Better Auth's
 * `bearer()` plugin reads; and an API key, `key`, which its API key plugin reads with
 * `enableSessionForAPIKeys`. It parses none of them: Better Auth decides which one resolves the
 * session.
 *
 * **Gotchas**
 *
 * - Better Auth names its cookie per deployment, `__Secure-` first over HTTPS and after `advanced.cookiePrefix`: a client may declare the default, as its browser sends the cookie on its own, but the server builds its descriptor with the name `BetterAuth.Service`'s `cookie` holds, or a cookie of another name never reaches Better Auth and the call is 401.
 * - Each credential declared is a scheme in OpenAPI and a challenge on a 401 whether or not the instance runs its plugin: leave out with `false` what the instance does not accept.
 */
export const credentials = <
  const O extends CredentialsOptions = CredentialsOptions,
>(
  options?: O
): Credentials<O> => {
  const cookie = options?.cookie ?? "better-auth.session_token";
  const apiKeyHeader = options?.apiKeyHeader ?? "x-api-key";

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return {
    ...(cookie === false
      ? {}
      : { session: HttpApiSecurity.apiKey({ in: "cookie", key: cookie }) }),
    token: HttpApiSecurity.bearer,
    ...(apiKeyHeader === false
      ? {}
      : { key: HttpApiSecurity.apiKey({ in: "header", key: apiKeyHeader }) }),
  } as Credentials<O>;
};
