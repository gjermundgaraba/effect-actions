import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpRouter } from "effect/http";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import { post, withBearer } from "../support/requests.js";
import { serve } from "../support/serve.js";

const prefix = "/.well-known/oauth-protected-resource";

class Caller extends Context.Service<Caller, string>()(
  "protected-resource/Caller"
) {
  static principal(caller: string) {
    return caller;
  }
}

const Login = Authentication.make("protected-resource.Login", Caller);

const Identify = Action.make("identify", {
  description: "Name the caller.",
  readOnly: true,
  caller: Caller,
  success: Schema.String,
});

const identify = Action.implement(Identify, () => Caller, {
  authorize: Action.allowAll,
});

const identifyAt = <ROut, E, R>(
  path: `/${string}`,
  authentication: Layer.Layer<ROut, E, R>
) =>
  ActionHttp.layer(
    ActionHttp.make([Identify], { authentication: Login, prefix: path }),
    identify
  ).pipe(Layer.provide(authentication));

let privateRoutes = 0;

const ownRoutePublishingDiscovery = (
  resource: string,
  options: {
    readonly scopesSupported?: readonly string[];
    readonly resourceName?: string;
  } = {}
) =>
  identifyAt(
    `/private/${(privateRoutes += 1)}`,
    Authentication.layer(Login, () => Effect.succeed("caller"), {
      protectedResource: {
        resource,
        authorizationServers: ["https://auth.example.com"],
        ...options,
      },
    })
  );

const refusingEveryRequest = (resource = "https://api.example.com/mcp") =>
  Authentication.layer(Login, () => Effect.fail(new Action.Unauthenticated()), {
    protectedResource: {
      resource,
      authorizationServers: ["https://auth.example.com"],
    },
  });

describe("a resource built at startup", () => {
  class Tenant extends Context.Service<Tenant, string>()(
    "protected-resource/BuiltTenant"
  ) {}

  class Resources extends Context.Service<
    Resources,
    Authentication.ProtectedResource | undefined
  >()("protected-resource/Resources") {}

  const resolveTenant = HttpRouter.middleware<{ provides: Tenant }>()((route) =>
    Effect.provideService(route, Tenant, "acme")
  );

  const resourceFromServiceCountingBuilds = () => {
    const builds = { count: 0 };

    const authentication = Authentication.layer(
      Login,
      Effect.map(Resources, (resource) => {
        builds.count += 1;

        return {
          verify: ({
            credential: token,
          }: {
            readonly credential: Redacted.Redacted;
          }) =>
            Effect.map(
              Tenant,
              (tenant) => `${Redacted.value(token)}@${tenant}`
            ),
          protectedResource: resource,
        };
      })
    );

    return { builds, authentication };
  };

  const routes = (
    authentication: ReturnType<
      typeof resourceFromServiceCountingBuilds
    >["authentication"],
    resource: Authentication.ProtectedResource | undefined
  ) => {
    const authenticate = authentication.pipe(
      Layer.provide(Layer.succeed(Resources, resource))
    );

    return Layer.mergeAll(
      identifyAt("/a", authenticate),
      identifyAt("/b", authenticate)
    ).pipe(Layer.provide(resolveTenant.layer));
  };

  it("publishes its discovery and names it in every challenge, built once", async () => {
    const { builds, authentication } = resourceFromServiceCountingBuilds();

    const web = serve(
      routes(authentication, {
        resource: "https://api.example.com/mcp",
        authorizationServers: ["https://auth.example.com"],
        scopesRequired: ["docs:read"],
      })
    );

    const discovered = await web.handler(
      new Request(`https://api.example.com${prefix}/mcp`)
    );

    expect(discovered.status).toBe(200);
    await expect(discovered.json()).resolves.toMatchObject({
      resource: "https://api.example.com/mcp",
    });

    const anonymous = await web.handler(post("/a/identify"));

    expect([
      anonymous.status,
      anonymous.headers.get("www-authenticate"),
    ]).toStrictEqual([
      401,
      `Bearer scope="docs:read", resource_metadata="https://api.example.com${prefix}/mcp"`,
    ]);

    const admitted = await web.handler(
      withBearer(post("/b/identify"), "alice")
    );

    await expect(admitted.json()).resolves.toBe("alice@acme");
    expect(builds.count).toBe(1);
  });
});

describe("discovery across origins", () => {
  const metadata = `https://api.example.com${prefix}/mcp`;
  const origin = "https://ui.example.com";

  const browserExampleCors = HttpRouter.cors({
    allowedOrigins: [origin],
    allowedMethods: ["POST"],
    allowedHeaders: ActionMcp.allowedHeaders,
  });

  const mcpVersionPreflightFrom = (from: string) =>
    new Request(metadata, {
      method: "OPTIONS",
      headers: {
        origin: from,
        "access-control-request-method": "GET",
        "access-control-request-headers": "mcp-protocol-version",
      },
    });

  const protectedRoutes = identifyAt("/private", refusingEveryRequest());

  it("lets any origin read the metadata and preflight it, unless the host's CORS runs first", async () => {
    const corsMergedAfterRoutes = serve(
      Layer.mergeAll(protectedRoutes, browserExampleCors)
    );

    for (const method of ["GET", "HEAD"]) {
      const read = await corsMergedAfterRoutes.handler(
        new Request(metadata, { method, headers: { origin } })
      );

      expect([
        read.status,
        read.headers.get("access-control-allow-origin"),
      ]).toStrictEqual([200, "*"]);
    }

    const allowed = await corsMergedAfterRoutes.handler(
      mcpVersionPreflightFrom(origin)
    );

    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("*");
    expect(allowed.headers.get("access-control-allow-methods")).toBe(
      "GET, HEAD, OPTIONS"
    );
    expect(allowed.headers.get("access-control-allow-headers")).toBe(
      "mcp-protocol-version"
    );
    expect(allowed.headers.get("vary")).toBe("Access-Control-Request-Headers");

    const corsMergedFirst = serve(
      Layer.mergeAll(browserExampleCors, protectedRoutes)
    );

    const read = await corsMergedFirst.handler(
      new Request(metadata, { headers: { origin } })
    );

    expect([
      read.status,
      read.headers.get("access-control-allow-origin"),
    ]).toStrictEqual([200, origin]);
  });
});

describe("the protected resource metadata route", () => {
  it("publishes metadata at the resource's well-known URL", async () => {
    const resource = "https://api.example.com/mcp?tenant=alice";

    const web = serve(
      Layer.mergeAll(
        ownRoutePublishingDiscovery(resource, {
          scopesSupported: ["admin:read", "admin:write"],
        }),
        ownRoutePublishingDiscovery("https://api.example.com", {
          resourceName: "Root",
        })
      )
    );

    const response = await web.handler(
      new Request(`https://api.example.com${prefix}/mcp?tenant=alice`)
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toStrictEqual({
      resource,
      authorization_servers: ["https://auth.example.com"],
      scopes_supported: ["admin:read", "admin:write"],
      bearer_methods_supported: ["header"],
    });

    const rootResourceAtBareWellKnownPath = await web.handler(
      new Request(`https://api.example.com${prefix}`)
    );

    expect(rootResourceAtBareWellKnownPath.status).toBe(200);
    await expect(rootResourceAtBareWellKnownPath.json()).resolves.toStrictEqual(
      {
        resource: "https://api.example.com",
        authorization_servers: ["https://auth.example.com"],
        bearer_methods_supported: ["header"],
        resource_name: "Root",
      }
    );
  });
});
