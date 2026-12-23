import { afterAll, describe, expect, it } from "@effect/vitest";
import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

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

  it("runs before authentication: a foreign Host is refused, not asked to sign in", async () => {
    const signedOut = await web.handler(post("http://localhost/api/v1/whoAmI"));

    const foreignHost = await web.handler(
      post("http://tracker.evil.example/api/v1/whoAmI")
    );

    expect([signedOut.status, foreignHost.status]).toStrictEqual([401, 403]);
    expect(foreignHost.headers.get("www-authenticate")).toBeNull();
  });
});
