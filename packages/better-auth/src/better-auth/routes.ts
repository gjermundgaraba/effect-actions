import type { AuthContext, BetterAuthPlugin } from "@better-auth/core";
import type { BetterAuthOptions } from "better-auth";
import { getEndpoints } from "better-auth/api";
import { Array as Arr } from "effect";
import type { Effect } from "effect";
import { HttpRouter } from "effect/http";
import type {
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { routesOverlap } from "rou3";

export type Selection<
  Options extends BetterAuthOptions,
  Endpoints = ReturnType<typeof getEndpoints<Options>>["api"],
> = {
  readonly [
    K in keyof Endpoints as Endpoints[K] extends {
      options: { metadata: { SERVER_ONLY: true } };
    }
      ? never
      : K
  ]?: true;
};

type Endpoint = NonNullable<BetterAuthPlugin["endpoints"]>[string];

const methods = (endpoint: Endpoint) => Arr.ensure(endpoint.options.method);

const isHttp = (endpoint: {
  readonly path?: string;
  readonly options: { readonly metadata?: { readonly SERVER_ONLY?: boolean } };
}) =>
  endpoint.path?.startsWith("/") === true &&
  endpoint.options.metadata?.SERVER_ONLY !== true;

const overlap = (selected: Endpoint, other: Endpoint) =>
  routesOverlap(
    selected.path.toLowerCase().replace(/\/\*$/u, "/**"),
    other.path.toLowerCase()
  ) &&
  methods(selected).some((verb) =>
    methods(other).some(
      (peer) =>
        verb === peer ||
        verb === "*" ||
        peer === "*" ||
        (verb === "GET" && peer === "HEAD")
    )
  );

const discovery = "/.well-known/oauth-authorization-server/*";

export type Handler = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError.HttpServerError,
  HttpServerRequest.HttpServerRequest
>;

export const routes = (
  context: AuthContext,
  options: BetterAuthOptions,
  handler: Handler
) => {
  const basePath =
    URL.parse(context.baseURL)?.pathname ??
    context.options.basePath ??
    "/api/auth";

  const base = basePath.replaceAll(/^\/+|\/+$/gu, "");

  const pathFor = (path: string): HttpRouter.PathInput =>
    base === "" ? `/${path.slice(1)}` : `/${base}${path}`;

  return (selection: "all" | Readonly<Record<string, true | undefined>>) => {
    if (selection === "all") {
      return [
        HttpRouter.route("*", pathFor("/*"), handler),
        HttpRouter.route("*", discovery, handler),
      ];
    }

    const api: Record<string, Endpoint> = getEndpoints(context, options).api;

    const omitted = Object.entries(api).filter(
      ([name, endpoint]) => selection[name] !== true && isHttp(endpoint)
    );

    const selected = Object.entries(selection).flatMap(([name, enabled]) => {
      if (enabled !== true) {
        return [];
      }

      const endpoint = api[name];

      if (endpoint === undefined || !isHttp(endpoint)) {
        throw new Error(
          `Better Auth has no HTTP endpoint "${name}". Select an endpoint configured on this instance.`
        );
      }

      const conflict = omitted.find(([, other]) => overlap(endpoint, other));

      if (conflict !== undefined) {
        throw new Error(
          `Better Auth route "${name}" overlaps "${conflict[0]}" (${conflict[1].path}). Select both or mount a narrower path with handler.`
        );
      }

      return methods(endpoint).map((verb) =>
        HttpRouter.route(verb, pathFor(endpoint.path), handler)
      );
    });

    if (selection["oauth2Authorize"] === true) {
      selected.push(HttpRouter.route("GET", discovery, handler));
    }

    return selected;
  };
};
