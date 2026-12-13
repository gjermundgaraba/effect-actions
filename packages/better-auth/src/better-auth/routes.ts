import type { AuthContext, BetterAuthPlugin } from "@better-auth/core";
import type { BetterAuthOptions } from "better-auth";
import { getEndpoints } from "better-auth/api";
import type { Effect } from "effect";
import { FindMyWay, HttpRouter } from "effect/http";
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
    const mounted = FindMyWay.make<string>();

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

      const path = pathFor(endpoint.path);

      return methods(endpoint).map((verb) => {
        if (verb === "*") {
          mounted.all(path, name);
        } else {
          mounted.on(verb, path, name);
        }

        return HttpRouter.route(verb, path, handler);
      });
    });

    for (const [name, endpoint] of Object.entries(api)) {
      if (selection[name] === true || !endpoint.path) {
        continue;
      }

      for (const method of methods(endpoint)) {
        const match = mounted.find(method, pathFor(endpoint.path));

        if (match !== undefined) {
          throw new Error(
            `Better Auth route "${match.handler}" also matches "${name}" (${method} ${endpoint.path}). Select both or mount a narrower path with handler.`
          );
        }
      }
    }

    if (selection["oauth2Authorize"] === true) {
      selected.push(HttpRouter.route("GET", discovery, handler));
    }

    return selected;
  };
};
