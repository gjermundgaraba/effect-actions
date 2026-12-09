import { afterAll, describe, expect, it } from "@effect/vitest";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { Http } from "../src/Api.js";
import { memory } from "../src/memory.js";
import { adminRoutes, publicRoutes } from "../src/routes.js";
import { reachedAtLocalhost, services } from "./support/services.js";

const web = HttpRouter.toWebHandler(
  publicRoutes.pipe(
    Layer.provide(HttpServer.layerServices),
    Layer.provide(services())
  )
);

const adminWeb = HttpRouter.toWebHandler(
  adminRoutes.pipe(
    Layer.provide(HttpServer.layerServices),
    Layer.provide([memory, reachedAtLocalhost])
  )
);

const post = (url: string, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: "{}",
  });

describe("the request policy", () => {
  afterAll(async () => {
    await Promise.all([web.dispose(), adminWeb.dispose()]);
  });

  it("refuses a foreign Host or Origin", async () => {
    const foreignHost = await web.handler(
      post("http://tracker.evil.example/api/v1/getStatus")
    );

    const foreignOrigin = await web.handler(
      post("http://localhost/api/v1/getStatus", {
        origin: "http://evil.example",
      })
    );

    expect([foreignHost.status, await foreignHost.text()]).toStrictEqual([
      403,
      "Forbidden",
    ]);
    expect([foreignOrigin.status, await foreignOrigin.text()]).toStrictEqual([
      403,
      "Forbidden",
    ]);
  });

  it("leaves the health probe out, for a load balancer calling the pod's own address", async () => {
    const probes = await Promise.all(
      [web, adminWeb].map(
        async ({ handler }) =>
          await handler(new Request("http://10.0.0.7:3000/healthz"))
      )
    );

    expect(probes.map(({ status }) => status)).toStrictEqual([200, 200]);
  });

  it("runs before authentication: a foreign Host is refused, not asked to sign in", async () => {
    const signedOut = await web.handler(post("http://localhost/api/v1/whoAmI"));

    const foreignHost = await web.handler(
      post("http://tracker.evil.example/api/v1/whoAmI")
    );

    expect([signedOut.status, foreignHost.status]).toStrictEqual([401, 403]);
    expect(foreignHost.headers.get("www-authenticate")).toBeNull();
  });

  it("answers the browser MCP client's origin, and its CORS preflight", async () => {
    const allowed = await web.handler(
      post("http://localhost/api/v1/getStatus", {
        origin: "http://localhost:6274",
      })
    );

    const preflight = await web.handler(
      new Request("http://localhost/mcp", {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:6274",
          "access-control-request-method": "POST",
          "access-control-request-headers":
            "authorization, mcp-protocol-version",
        },
      })
    );

    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:6274"
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain(
      "MCP-Protocol-Version"
    );
    expect(allowed.headers.get("access-control-expose-headers")).toContain(
      "Mcp-Session-Id"
    );
  });

  it("lets a browser client of an MCP revision with sessions end its session", async () => {
    const preflight = await web.handler(
      new Request("http://localhost/mcp", {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:6274",
          "access-control-request-method": "DELETE",
          "access-control-request-headers": "authorization, mcp-session-id",
        },
      })
    );

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain(
      "DELETE"
    );
    expect(preflight.headers.get("access-control-allow-headers")).toContain(
      "Mcp-Session-Id"
    );
  });

  it("covers the admin port too, a valid key included", async () => {
    const key = { "x-operator-key": "ops-key" };

    const here = await adminWeb.handler(
      post("http://localhost/admin/listWorkspaces", key)
    );

    const foreignHost = await adminWeb.handler(
      post("http://tracker.evil.example/admin/listWorkspaces", key)
    );

    expect([here.status, foreignHost.status]).toStrictEqual([200, 403]);
  });

  it.effect(
    "leaves the typed client, served from the same web handler, alone",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionHttp.client(Http);

        expect(yield* client.getStatus()).toMatchObject({
          service: "tracker",
          workspaces: 2,
        });
      }).pipe(Effect.provide(Testing.layer(web.handler)))
  );
});
