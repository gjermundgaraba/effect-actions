import {
  Context,
  Effect,
  Function,
  Layer,
  Match,
  Option,
  Predicate,
  Redacted,
} from "effect";
import type { Array as Arr, Schema, Scope } from "effect";
import {
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import {
  HttpApiBuilder,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

import type { Errors } from "../contract/Action.js";
import type { Codec } from "../contract/codec.js";
import { assertDistinctTags, errorList } from "../contract/declared.js";
import type { ErrorsOf } from "../contract/declared.js";
import {
  builtIns,
  scopeToken,
  Unauthenticated,
  Unavailable,
} from "../contract/errors.js";
import type { Refusal } from "../contract/errors.js";
import type { Known } from "../contract/implementation.js";
import { isScheme, providerOf, schemesOf } from "./provider.js";
import type {
  Any,
  Credential,
  Descriptor,
  Presented,
  Provider,
  Runtime,
  Scheme,
  Schemes,
  Security,
  SecurityMiddleware,
  VerifierFailure,
} from "./provider.js";
import {
  answer,
  answerStepUp,
  bearer,
  challenge,
  declaredResponse,
  isRefusal,
  isStepUp,
  plain,
} from "./refusal.js";

const bearerAuthorizationHeader = /^[ \t]*Bearer +(?<token>.*[^ \t])[ \t]*$/iu;

/**
 * The bearer token of an `Authorization` header, `authorization`, or none, read as Effect's
 * `HttpApiSecurity.bearer` reads it for routes and MCP: the scheme matched case-insensitively,
 * as RFC 9110 requires, and the token `Redacted`. It is for a caller the router never routes,
 * which holds the header and no request; a route of the host's own is authenticated by
 * `protect`.
 */
export const bearerTokenOf = (
  authorization: string | null | undefined
): Option.Option<Redacted.Redacted> =>
  Option.map(
    Option.fromNullishOr(
      bearerAuthorizationHeader.exec(authorization ?? "")?.groups?.["token"]
    ),
    (token): Redacted.Redacted => Redacted.make(token)
  );

/** An OAuth protected resource (RFC 9728), as `layer` publishes it. */
export interface ProtectedResource {
  /**
   * OAuth resource identifier: the public URL of the endpoint clients connect to, such as
   * `${url}/mcp`, or its origin, such as `https://api.example.com`, which MCP allows to name one
   * resource for every endpoint it serves. Discovery is served at
   * `/.well-known/oauth-protected-resource` followed by its path and query.
   *
   * **Gotchas**
   *
   * - A client applying RFC 9728 §3.3 strictly finds no authorization server for an origin, since metadata reached from a challenge must name the URL it requested; the official MCP client accepts it, and the endpoint's URL works with both.
   * - Discovery answers 404, and an MCP client finds no authorization server, when a request's path and query differ from this URL's, or when the provider is provided to no served layer.
   * - That it and `authorizationServers` are HTTPS, or loopback HTTP in development, is the deployment's to ensure: nothing checks it.
   */
  readonly resource: string;
  /** Where clients get tokens, your authorization servers' issuers: nonempty. */
  readonly authorizationServers: Arr.NonEmptyReadonlyArray<string>;
  /**
   * Every scope the resource accepts, each an OAuth scope token, which a client requests when a
   * 401 names none.
   */
  readonly scopesSupported?: readonly string[];
  /**
   * The scopes every 401 names, each an OAuth scope token: what a client requests when it
   * authenticates, rather than every scope supported.
   *
   * **Gotchas**
   *
   * - Give it whenever some actions need scopes others do not, or a user who only reads is asked to consent to writes on first login.
   */
  readonly scopesRequired?: Arr.NonEmptyReadonlyArray<string>;
  /** A human-readable name of the resource, published as `resource_name`. */
  readonly resourceName?: string;
}

const metadataUrlOf = (options: ProtectedResource): URL => {
  const resource = new URL(options.resource);
  const url = new URL(resource);
  url.pathname = `/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`;

  return url;
};

interface Named {
  readonly scope: string | undefined;
  readonly metadataUrl: string | undefined;
}

const namedOf = (options: ProtectedResource | undefined): Named => ({
  scope: options?.scopesRequired?.join(" "),
  metadataUrl: options === undefined ? undefined : metadataUrlOf(options).href,
});

const assertPublishableResource = (
  oauth: boolean,
  options:
    | ProtectedResource
    | Effect.Effect<unknown, unknown, unknown>
    | undefined
): void => {
  if (options === undefined) {
    return;
  }

  if (!oauth) {
    throw new Error(
      "A protected resource is published only for a Bearer scheme: drop `protectedResource`, or authenticate with a Bearer descriptor"
    );
  }

  if (Effect.isEffect(options)) {
    return;
  }

  for (const key of ["scopesSupported", "scopesRequired"] as const) {
    const invalid = options[key]?.find((scope) => !scopeToken.test(scope));

    if (invalid !== undefined) {
      throw new Error(
        `Invalid scope in ${key}: "${invalid}", not an OAuth scope token: give each scope as its own element, of printable ASCII without a space, '"' or '\\'`
      );
    }
  }

  const resource = URL.parse(options.resource);

  if (resource === null) {
    throw new Error(
      `A protected resource is an absolute URL: ${JSON.stringify(options.resource)} is not one; give the public URL of the endpoint clients connect to, such as https://api.example.com/mcp, read from configuration`
    );
  }

  if (resource.href.includes("#")) {
    throw new Error(
      `A protected resource has no fragment: ${options.resource}; drop the "#", which no request URL carries, so its discovery would never answer`
    );
  }
};

const withNoStoreAndChallenge = (
  response: HttpServerResponse.HttpServerResponse,
  wwwAuthenticate: string | undefined
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.setHeaders(response, {
    ...(response.headers["cache-control"] === undefined
      ? { "cache-control": "no-store" }
      : {}),
    ...(wwwAuthenticate !== undefined &&
    response.status === 401 &&
    response.headers["www-authenticate"] === undefined
      ? { "www-authenticate": wwwAuthenticate }
      : {}),
  });

const isBearer = (security: Security): boolean =>
  Predicate.isTagged(security, "Http") &&
  security.scheme.toLowerCase() === "bearer";

const openApiComponentKey = /^[\w.-]+$/u;

const nonBearerChallengeOf = (
  security: Security,
  name: string
): string | undefined =>
  Match.value(security).pipe(
    Match.tag("Http", ({ scheme }) => challenge(scheme, [])),
    Match.tag("Basic", () => challenge("Basic", [["realm", name]])),
    Match.tag("ApiKey", Function.constUndefined),
    Match.exhaustive
  );

/** What `refusalResponse` answers about. */
export interface RefusalResponseOptions<D extends Any = Any> {
  /**
   * The descriptor refusing, whose scheme decides the challenge as on its routes: Bearer's when
   * left out, as `protectedResource` and `authorization` shape it; what another scheme gives up
   * is on `Options.security`. An error it declares is sent as its endpoints declare it.
   */
  readonly authentication?: D | undefined;
  /**
   * The OAuth protected resource refusing, the one given to `layer`: every challenge then names
   * its metadata URL, and a 401's its `scopesRequired`. Where `layer` builds the resource from
   * configuration, build this one from the same configuration.
   */
  readonly protectedResource?: ProtectedResource | undefined;
  /**
   * The request's `Authorization` header, as the web `Headers.get` gives it, which decides whether a
   * 401 names `invalid_token`.
   */
  readonly authorization?: string | null | undefined;
}

type Answering = <E, R>(
  route: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>;

interface Refusing {
  readonly schemes: readonly Scheme[];
  readonly missing: Unauthenticated;
  readonly challenge: (chosen: Scheme | undefined) => string | undefined;
  readonly response: (
    error: unknown
  ) => HttpServerResponse.HttpServerResponse | undefined;
  readonly stepUp: Answering;
  readonly answeringStepUp: Answering;
}

const refusingOf = (
  authentication: Pick<Any, "error" | "name" | "security"> | undefined,
  resource: ProtectedResource | undefined
): Refusing => {
  const name = authentication?.name ?? "";
  const declared = authentication?.error ?? [];

  const schemes = schemesOf({
    name,
    security: authentication?.security ?? HttpApiSecurity.bearer,
  });

  const oauth = schemes.some((scheme) => isBearer(scheme.security));

  assertPublishableResource(oauth, resource);

  const { scope, metadataUrl } = namedOf(resource);

  const challengeOf = (scheme: Scheme, chosen: Scheme | undefined) =>
    isBearer(scheme.security)
      ? bearer([
          ["error", scheme === chosen ? "invalid_token" : undefined],
          ["scope", scope],
          ["resource_metadata", metadataUrl],
        ])
      : nonBearerChallengeOf(scheme.security, name);

  return {
    schemes,
    missing: new Unauthenticated({
      message: oauth
        ? "A bearer token is required."
        : "A credential is required.",
    }),
    challenge: (chosen) => {
      const challenges = schemes.flatMap(
        (scheme) => challengeOf(scheme, chosen) ?? []
      );

      return challenges.length === 0 ? undefined : challenges.join(", ");
    },
    response: (error) => {
      if (!isRefusal(error)) {
        return declaredResponse([Unavailable, ...declared], error);
      }

      return oauth ? answer(error, metadataUrl) : plain(error);
    },
    stepUp: (route) =>
      oauth
        ? Effect.catchIf(route, isStepUp, (error) =>
            Effect.succeed(answer(error, metadataUrl))
          )
        : route,
    answeringStepUp: (route) =>
      oauth ? answerStepUp(route, metadataUrl) : route,
  };
};

type DeclaredOf<D> = D extends { readonly error: infer E extends Errors }
  ? E[number]["Type"]
  : never;

/**
 * The response `layer` answers a refusal with, for a caller the router never routes, such as a
 * Node `upgrade` handler admitting a socket, which holds a header and no request: read its token
 * with `bearerTokenOf`, verify it with the routes' verifier, and answer a failure with this. It
 * holds the refusal's status and JSON, `Cache-Control: no-store` and the challenge `options`
 * decide: under Bearer an `Unauthenticated`'s, or the `insufficient_scope` of a `Forbidden`
 * naming scopes. `HttpServerResponse.toWeb` gives it as a web `Response`.
 */
export const refusalResponse = <D extends Any = never>(
  error: Refusal | Unavailable | DeclaredOf<D>,
  options?: RefusalResponseOptions<D>
): HttpServerResponse.HttpServerResponse => {
  const refusing = refusingOf(
    options?.authentication,
    options?.protectedResource
  );

  const response = refusing.response(error);

  if (response === undefined) {
    throw new Error(
      "Not a refusal, nor an error the authentication declares: pass the descriptor declaring it as `authentication`, or answer the error yourself"
    );
  }

  return withNoStoreAndChallenge(
    response,
    refusing.challenge(
      Option.isSome(bearerTokenOf(options?.authorization))
        ? refusing.schemes.find((scheme) => isBearer(scheme.security))
        : undefined
    )
  );
};

const mayResolveToDiscoveryPath = /\.well-known|[\t\n\r]/u;

const corsPreflight = (request: HttpServerRequest.HttpServerRequest) => {
  const requested = request.headers["access-control-request-headers"];

  return HttpServerResponse.empty({
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, HEAD, OPTIONS",
      ...(requested === undefined
        ? {}
        : {
            "access-control-allow-headers": requested,
            vary: "Access-Control-Request-Headers",
          }),
    },
  });
};

const discoveryMiddleware = (options: ProtectedResource) => {
  const discoveryUrl = metadataUrlOf(options);
  const target = discoveryUrl.href.slice(discoveryUrl.origin.length);

  const metadata = HttpServerResponse.jsonUnsafe(
    {
      resource: options.resource,
      authorization_servers: options.authorizationServers,
      bearer_methods_supported: ["header"],
      scopes_supported: options.scopesSupported,
      resource_name: options.resourceName,
    },
    { headers: { "access-control-allow-origin": "*" } }
  );

  return <E, R>(
    next: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
  ) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
      const targeted =
        mayResolveToDiscoveryPath.test(request.url) &&
        URL.canParse(request.url, discoveryUrl.origin) &&
        new URL(request.url, discoveryUrl.origin).href.slice(
          discoveryUrl.origin.length
        ) === target;

      if (targeted && (request.method === "GET" || request.method === "HEAD")) {
        return Effect.succeed(metadata);
      }

      if (targeted && request.method === "OPTIONS") {
        return Effect.succeed(corsPreflight(request));
      }

      return next;
    });
};

/** What `make` takes besides the name and the identity `A`. */
export interface Options<A = unknown> {
  /**
   * The native scheme a caller proves the identity by, Bearer when left out: an API key in a
   * cookie, a header or the query, such as `HttpApiSecurity.apiKey({ in: "cookie", key: "session" })`,
   * or `HttpApiSecurity.basic`; or, for a host accepting any of several credentials, a non-empty
   * record of named schemes, such as `{ session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }), token: HttpApiSecurity.bearer }`,
   * whose verifier receives the chosen one's name beside its credential. Only Bearer speaks
   * OAuth: discovery, challenges naming scopes, and step-up, kept by a record holding it.
   *
   * **Gotchas**
   *
   * - A record verifies the first scheme, in declaration order, whose credential the request presents, and its refusal is final: a request sending a cookie and a token is answered by the first declared alone, never retried with the other.
   * - An API key in the query, or in a header the host's `HttpMiddleware.TracerHeaderFilter` records, is redacted from the spans of `ActionHttp` endpoints and `ActionHttp.client` calls alone: any other route, `ActionMcp` and `protect`ed routes included, records it as sent in its span's URL or headers.
   */
  readonly security?: Schemes;
  /**
   * What the verifier may fail with besides a refusal, such as its provider being unreachable:
   * one schema, or a list. Every protected endpoint declares it, so clients decode it.
   *
   * **Gotchas**
   *
   * - A failure that is not the caller's, such as an issuer the verifier cannot reach, is the built-in `Action.Unavailable`, which every verifier may fail with undeclared, or an error of its own declared here with `{ httpApiStatus: 503 }`: an `Unauthenticated` would have the caller sign in again.
   */
  readonly error?: Errors | Errors[number];
  /**
   * The stable id of an identity, such as its user id, `(user) => user.id`: what a surface keys
   * by caller, a poll subscription's `subscription` hook, a webhook subscription and an
   * idempotency key.
   *
   * **Gotchas**
   *
   * - Two identities with one principal share those, so give each its own: a tenant's id alone merges its users, who share subscription hooks, webhook subscriptions and each other's kept answers.
   */
  readonly principal: (identity: A) => string;
  /**
   * The identity's schema, its `Type` the identity: how a surface keeps an identity past a
   * restart, as `Webhook.layer` with `persist` keeps each webhook subscriber's, its JSON in the
   * store.
   *
   * **Gotchas**
   *
   * - `Webhook.layer` with `persist` refuses to serve a protected event by webhook without it, its message naming this option.
   */
  readonly schema?: Codec | undefined;
}

type PrincipalOf<A> = NoInfer<Pick<Options<A>, "principal">>;

type SchemaOf<O, A> = O extends { readonly schema: infer S extends Schema.Top }
  ? [S["Type"], A] extends [A, S["Type"]]
    ? unknown
    : { readonly schema: "a schema whose Type is the identity's" }
  : unknown;

type SecurityOf<O> = O extends { readonly security: infer S extends Schemes }
  ? S
  : "security" extends keyof O
    ? NonNullable<O["security" & keyof O]> | HttpApiSecurity.Http
    : HttpApiSecurity.Http;

type NonEmptyOf<O> = O extends { readonly security: infer S }
  ? [S] extends [Security]
    ? unknown
    : [keyof S] extends [never]
      ? { readonly security: "a scheme, or a non-empty record of them" }
      : unknown
  : unknown;

/**
 * Browser-safe declaration shared by clients and remote surfaces: the `identity` it
 * authenticates, and the scheme a caller proves it by, `Options.security`. The literal name
 * identifies the provider, like a native Context.Key name, and the scheme's OpenAPI key, or, for
 * a record, `<name>.<scheme>` each; reuse one name only for one declaration, whose values a
 * server and a client may hold as `layer` says.
 * Guide: `docs/Authentication.md` in this package; in an application: `examples/notes-service/src/identity/`.
 */
export const make = <
  const Name extends string,
  I,
  A,
  const O extends Options<never>,
>(
  name: Name,
  identity: Context.Key<I, A>,
  options: O &
    NoInfer<Known<O, Options>> &
    PrincipalOf<A> &
    SchemaOf<O, A> &
    NonEmptyOf<O>
): Descriptor<I, A, SecurityOf<O>, Name, ErrorsOf<O>> => {
  if (
    !Predicate.hasProperty(options, "principal") ||
    !Predicate.isFunction(options.principal)
  ) {
    throw new TypeError(
      `Authentication "${name}" has no principal: give it the stable id of an identity, such as (user) => user.id`
    );
  }

  const security: Schemes = options.security ?? HttpApiSecurity.bearer;
  const error = errorList(options.error);
  const { principal, schema } = options;

  if (!openApiComponentKey.test(name)) {
    throw new Error(
      `Invalid authentication name: ${JSON.stringify(name)}, not an OpenAPI key: use only letters, digits, "_", "." and "-"`
    );
  }

  assertDistinctTags(`Authentication "${name}"`, [...builtIns, ...error]);

  if (
    !isScheme(security) &&
    (!Predicate.isObject(security) ||
      Object.keys(security).length === 0 ||
      !Object.values(security).every(isScheme))
  ) {
    throw new Error(
      "Authentication takes a native HttpApiSecurity scheme as `security`, or a non-empty record of them: omit it for Bearer, or give schemes such as `HttpApiSecurity.basic`"
    );
  }

  const schemes = schemesOf({ name, security });

  for (const { key } of schemes) {
    if (!openApiComponentKey.test(key)) {
      throw new Error(
        `Invalid scheme name: ${JSON.stringify(key)}, not an OpenAPI key: use only letters, digits, "_", "." and "-"`
      );
    }
  }

  return {
    name,
    identity,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    security: security as SecurityOf<O>,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    error: error as ErrorsOf<O>,
    principal,
    ...(schema === undefined ? {} : { schema }),
    "~provider": Context.Service<Provider<I, Name>, Runtime>(
      `effect-actions/Authentication/Provider/${name}`
    ),
    "~middleware": HttpApiMiddleware.Service<
      SecurityMiddleware<I, Name>,
      { provides: I }
    >()(`effect-actions/Authentication/Security/${name}`, {
      security: Object.fromEntries(
        schemes.map(({ key, security: scheme }) => [key, scheme])
      ),
    }),
    "~verified": Context.Service<never, unknown>(
      `effect-actions/Authentication/Verified/${name}`
    ),
  };
};

export type { Any, Descriptor, Provider } from "./provider.js";

/**
 * A descriptor's verifier: the credential its scheme decodes, as Effect's own decoder gives
 * it, or for a record of schemes `{ scheme, credential }`, the chosen scheme's name and its
 * credential, to the identity, or a refusal, `Action.Unavailable`, or an error the descriptor declares, `E`. Its services
 * belong to the request; one it needs at startup, such as a user directory, is yielded by an
 * Effect that builds the verifier, given to `layer` in its place. It sets a header on the
 * response, whether the call then succeeds or is refused, with
 * `HttpEffect.appendPreResponseHandler`, and the renewed cookies in the web `Headers` an auth
 * library returns with
 * `HttpServerResponse.mergeCookies(response, Cookies.fromSetCookie(headers.getSetCookie()))`.
 *
 * **Gotchas**
 *
 * - `HttpServerResponse.setHeader(response, "set-cookie", …)` keeps one cookie: a response holds one value per header name and its cookies apart, so merge them.
 * - Over `ActionRpc` append none: a socket's upgrade was answered before any message, so each message's handler is never sent and is held for the socket's life, and a batch over HTTP sends only what its first answer saw; a session it renews reaches the client through `ActionHttp`, `ActionMcp` and `protect`.
 * - The library reads no token: its signature, expiry and audience are the verifier's to check, with your authorization server's library; fail a token issued for another resource with `Unauthenticated`.
 * - Only a missing or empty credential is refused before it runs; Basic's reaches it when its username or its password is non-empty, so it may receive an empty username.
 */
export type Verify<A, S extends Schemes, R, E = never> = (
  credential: Presented<S>
) => Effect.Effect<A, Refusal | Unavailable | E, R>;

/** What `layer` takes besides the descriptor and the verifier. */
export interface LayerOptions<EP = never, RP = never, EC = never, RC = never> {
  /**
   * Bearer only: the OAuth protected resource (RFC 9728) to publish, or an Effect building it
   * when the provider is built; left out, or built as `undefined`, nothing is published. The
   * provider then serves its discovery and names it in every challenge, so an MCP client given a
   * 401 finds the authorization server; without it the challenge names nowhere to sign in.
   *
   * **Gotchas**
   *
   * - Under another scheme it is a type error, or, for an `Http` scheme the types cannot tell from Bearer, a throw at `layer`.
   * - A literal URL is right in one deployment only: in every other, the published `resource` and each challenge's metadata URL name another server, where an MCP client then looks for its authorization server; give an Effect reading configuration.
   * - Discovery is public: it answers before routing, to any origin, so no authentication and no route middleware covers it; global middleware covers it only when provided after the provider, as `examples/kitchen-sink/src/routes.ts` shows.
   */
  readonly protectedResource?:
    | ProtectedResource
    | Effect.Effect<ProtectedResource | undefined, EP, RP>;
  /**
   * The name the provider reads the descriptor's cookie schemes from, or an Effect building it
   * when the provider is built; the descriptor's own when left out. It is for a cookie the server
   * names per deployment, as an auth library does over HTTPS, so one descriptor serves the server
   * and its clients, whose browsers send the cookie on their own. A descriptor without a cookie
   * scheme reads none.
   *
   * **Gotchas**
   *
   * - The descriptor keeps its own name, so the OpenAPI document and a client that sets the cookie itself, with `HttpApiClient.securityEncode`, use that one: such a client is refused unless the names agree.
   */
  readonly cookie?: string | Effect.Effect<string, EC, RC>;
}

type ResourceOf<S> = [S] extends [Security]
  ? [S] extends [HttpApiSecurity.Http]
    ? unknown
    : { readonly protectedResource?: undefined }
  : [Extract<S[keyof S], HttpApiSecurity.Http>] extends [never]
    ? { readonly protectedResource?: undefined }
    : unknown;

interface Chosen {
  readonly scheme: Scheme;
  readonly credential: Credential;
}

const presented = (credential: Credential): boolean =>
  Redacted.isRedacted(credential)
    ? Redacted.value(credential) !== ""
    : credential.username !== "" || Redacted.value(credential.password) !== "";

type Erased = (presented: unknown) => Effect.Effect<unknown, unknown, unknown>;

type Resource =
  | ProtectedResource
  | Effect.Effect<ProtectedResource | undefined, unknown, unknown>
  | undefined;

type Cookie = string | Effect.Effect<string, unknown, unknown> | undefined;

const readFrom =
  (cookie: string | undefined) =>
  (security: Security): Security =>
    cookie !== undefined &&
    Predicate.isTagged(security, "ApiKey") &&
    security.in === "cookie"
      ? HttpApiSecurity.apiKey({ in: "cookie", key: cookie })
      : security;

/**
 * The provider of `authentication`: `verify`, or an Effect building it once per layer graph, run on
 * each remote request a protected action receives, and on every request presenting a credential
 * to an MCP endpoint that serves one, with the credential the descriptor's scheme decodes. A
 * Bearer scheme may publish the OAuth protected resource `protectedResource`, on the
 * `HttpRouter` it then requires.
 *
 * **Gotchas**
 *
 * - Call it once per descriptor, and provide that value to every layer serving a protected action: nothing else satisfies the provider they require, neither the identity nor another descriptor's provider, which type-checks under the same name and identity, then dies when the layer builds; a cookie name the server decides at startup is its `cookie` option, not another descriptor.
 * - Over `ActionRpc` a verifier reading `HttpServerRequest` reads one holding the message's headers alone, a socket's upgrade headers before its own, at `/` with no query or body, on every protocol: one judging the URL or query sees none of the client's.
 */
export function layer<
  const Name extends string,
  I,
  A,
  const S extends Schemes,
  E extends Errors,
  R,
  EX = never,
  RX = never,
  P extends Resource = undefined,
  C extends Cookie = undefined,
>(
  authentication: Descriptor<I, A, S, Name, E>,
  verify:
    | Verify<NoInfer<A>, NoInfer<S>, R, NoInfer<E[number]["Type"]>>
    | Effect.Effect<
        Verify<NoInfer<A>, NoInfer<S>, R, NoInfer<E[number]["Type"]>>,
        EX,
        RX
      >,
  options?: {
    /** The OAuth protected resource to publish: its rules are on `LayerOptions.protectedResource`. */
    readonly protectedResource?: P;
    /** The name of the cookie read: its rules are on `LayerOptions.cookie`. */
    readonly cookie?: C;
  } & ResourceOf<S>
): Layer.Layer<
  Provider<I, Name>,
  EX | Effect.Error<P> | Effect.Error<C>,
  | ([P] extends [undefined] ? never : HttpRouter.HttpRouter)
  | Exclude<RX | Effect.Services<P> | Effect.Services<C>, Scope.Scope>
  | HttpRouter.Request.From<"Requires", Exclude<R, HttpRouter.Provided>>
>;
export function layer(
  authentication: Any,
  verify: Erased | Effect.Effect<Erased, unknown, unknown>,
  options: LayerOptions<unknown, unknown, unknown, unknown> = {}
): Layer.Layer<Provider<unknown>, unknown, unknown> {
  const { protectedResource, cookie } = options;

  const published = (built: ProtectedResource | undefined) => ({
    refusing: refusingOf(authentication, built),
    discovery: built === undefined ? undefined : discoveryMiddleware(built),
  });

  const resource = Effect.isEffect(protectedResource)
    ? Effect.map(protectedResource, published)
    : Effect.succeed(published(protectedResource));

  return Layer.effect(
    authentication["~provider"],
    Effect.gen(function* () {
      const { refusing, discovery } = yield* resource;

      if (discovery !== undefined) {
        const router = yield* HttpRouter.HttpRouter;
        yield* router.addGlobalMiddleware(discovery);
      }

      const read = readFrom(Effect.isEffect(cookie) ? yield* cookie : cookie);

      const reading = refusing.schemes.map(
        (scheme) => [scheme, read(scheme.security)] as const
      );

      const verifier = Effect.isEffect(verify) ? yield* verify : verify;

      if (!Predicate.isFunction(verifier)) {
        return yield* Effect.die(
          new Error(
            "Missing verify: pass a verify function, or an Effect building one"
          )
        );
      }

      const decode = Effect.gen(function* () {
        for (const [scheme, security] of reading) {
          const credential = yield* HttpApiBuilder.securityDecode(security);

          if (presented(credential)) {
            return { scheme, credential };
          }
        }

        return undefined;
      });

      const authenticate = (chosen: Chosen | undefined) => {
        if (chosen === undefined) {
          return Effect.fail(refusing.missing);
        }

        const { scheme, credential } = chosen;

        return verifier(
          scheme.name === undefined
            ? credential
            : { scheme: scheme.name, credential }
        );
      };

      const noStoreOnFailure = HttpEffect.appendPreResponseHandler(
        (_request, response) =>
          Effect.succeed(
            HttpServerResponse.setHeader(response, "cache-control", "no-store")
          )
      );

      const refuse = (error: VerifierFailure) =>
        Effect.suspend(() => {
          const response = refusing.response(error);

          return response === undefined
            ? Effect.die(error)
            : Effect.succeed(response);
        });

      const verified = (
        chosen: Chosen | undefined,
        route: Effect.Effect<
          HttpServerResponse.HttpServerResponse,
          unknown,
          unknown
        >,
        slot: Context.Key<unknown, unknown>
      ) => {
        const wwwAuthenticate = refusing.challenge(chosen?.scheme);

        return Effect.matchEffect(authenticate(chosen), {
          onFailure: refuse,
          onSuccess: (actor) => Effect.provideService(route, slot, actor),
        }).pipe(
          Effect.onError(() => noStoreOnFailure),
          HttpEffect.withPreResponseHandler((_request, response) =>
            Effect.succeed(withNoStoreAndChallenge(response, wwwAuthenticate))
          )
        );
      };

      const verifiedRoute = (
        route: Effect.Effect<
          HttpServerResponse.HttpServerResponse,
          unknown,
          unknown
        >
      ) =>
        Effect.flatMap(decode, (chosen) =>
          verified(chosen, route, authentication.identity)
        );

      return {
        descriptor: authentication,
        authenticate: Effect.flatMap(decode, authenticate),
        middleware: Object.fromEntries(
          refusing.schemes.map(({ key }) => [key, verifiedRoute])
        ),
        stepUp: refusing.stepUp,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        http: ((route, optional) =>
          Effect.flatMap(decode, (chosen) =>
            optional && chosen === undefined
              ? route
              : verified(
                  chosen,
                  refusing.answeringStepUp(route),
                  authentication["~verified"]
                )
          )) as Runtime["http"],
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        route: ((
          route: Effect.Effect<
            HttpServerResponse.HttpServerResponse,
            unknown,
            unknown
          >
        ) =>
          verifiedRoute(
            Effect.catchIf(route, isRefusal, refuse)
          )) as Runtime["route"],
      };
    })
  );
}

type Provides<I> = unknown extends I ? never : I;

/**
 * What `protect` returns for a descriptor named `Name` authenticating the identity `I`: router
 * middleware providing it, answering a refusal its routes fail with, and requiring the
 * descriptor's provider. Named so a package emitting declarations can export one.
 */
export type Protection<I, Name extends string> = HttpRouter.Middleware<{
  provides: Provides<I>;
  handles: Refusal;
  error: never;
  requires: never;
  layerError: never;
  layerRequires: Provider<I, Name>;
}>;

/**
 * Native router middleware authenticating a route of the host's own, such as an export, a page
 * frame or a WebSocket upgrade, as its actions' routes are: the credential its scheme decodes,
 * verified by `authentication`'s provider, which its layer requires, and the identity provided
 * to the route. A missing or invalid credential, and a refusal the route fails with, such as a
 * scope check's `Forbidden`, are answered as on an action route: status, JSON and challenge,
 * stepping up under Bearer.
 *
 * **Gotchas**
 *
 * - No authorizer runs for its routes: each states its own authorization, such as by running the `authorize` of the action it mirrors.
 * - Every response to a request it covers is `Cache-Control: no-store` unless the route states its own caching; a route that does says `private` unless its answer is the same for every caller, or a cache in front of the server may serve it to anyone.
 * - A failure that enclosing middleware serializes is `no-store` whatever the route set: only a response the route itself returns keeps its caching.
 * - An erased descriptor, `Any`, provides no service the types can name: its identity is `unknown`, which would discharge every request service the route owes.
 */
export const protect = <
  I,
  A,
  S extends Schemes,
  Name extends string,
  E extends Errors,
>(
  authentication: Descriptor<I, A, S, Name, E>
): Protection<I, Name> =>
  HttpRouter.middleware<{ provides: Provides<I>; handles: Refusal }>()(
    Effect.map(
      providerOf(authentication),
      (runtime) => (route) => runtime.route(route)
    )
  );
