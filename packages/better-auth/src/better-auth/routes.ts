import type { AuthContext, BetterAuthPlugin } from "@better-auth/core";
import type { BetterAuthOptions } from "better-auth";
import { getEndpoints } from "better-auth/api";
import type { Effect } from "effect";
import { HttpRouter } from "effect/http";
import type {
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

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

const methods = ({ options: { method } }: Endpoint) =>
  Array.isArray(method) ? method : [method];

const segments = (path: string) =>
  path.toLowerCase().split("/").filter(Boolean);

const pathsOverlap = (a: string, b: string) => {
  const left = segments(a);
  const right = segments(b);

  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];

    if (x === "*" || y === "*") {
      return true;
    }

    if (
      x === undefined ||
      y === undefined ||
      (x !== y && !x.startsWith(":") && !y.startsWith(":"))
    ) {
      return false;
    }
  }

  return true;
};

const overlap = (selected: Endpoint, other: Endpoint) =>
  pathsOverlap(selected.path, other.path) &&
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
      ([name, endpoint]) =>
        selection[name] !== true && endpoint.path?.startsWith("/")
    );

    const selected = Object.entries(selection).flatMap(([name, enabled]) => {
      if (enabled !== true) {
        return [];
      }

      const endpoint = api[name];

      if (endpoint?.path?.startsWith("/") !== true) {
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
