import assert from "node:assert/strict";

import { describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";

import * as RequestPolicy from "../../src/http/RequestPolicy.js";

const publicUrl = new URL("https://notes.example");

const policy = RequestPolicy.make({ publicUrl, allowedOrigins: ["wtf://app"] });

const requestOf = (target: string, host: string | undefined, origin?: string) =>
  new Request(new URL(target, "https://request.example"), {
    headers: {
      ...(host === undefined ? {} : { host }),
      ...(origin === undefined ? {} : { origin }),
    },
  });

const allows = (
  target: string,
  host: string | undefined,
  origin?: string
): boolean => policy.allows(requestOf(target, host, origin));

describe("the request policy", () => {
  it("the Host header must equal the public host, as sent", () => {
    assert.equal(allows("/api", "notes.example"), true);
    assert.equal(allows("/api", "other.example"), false);
    assert.equal(allows("/api", "notes.example:443"), false);
    assert.equal(allows("/api", "NOTES.EXAMPLE"), false);
    assert.equal(allows("/api", undefined), false);
    assert.equal(allows("/api", ""), false);
  });

  it("an Origin is optional, but when sent must be the public one or explicitly allowed", () => {
    assert.equal(allows("/api", "notes.example", undefined), true);
    assert.equal(
      allows("/api", "notes.example", "https://notes.example"),
      true
    );
    assert.equal(allows("/api", "notes.example", "wtf://app"), true);
    assert.equal(
      allows("/api", "notes.example", "https://evil.example"),
      false
    );
    assert.equal(
      allows("/api", "notes.example", "https://notes.example.evil"),
      false
    );
    assert.equal(allows("/api", "notes.example", "null"), false);
    assert.equal(
      allows("/api", "notes.example", "https://notes.example/"),
      false
    );
  });

  it("the middleware refuses before any handler runs", async () => {
    let handled = 0;

    const routes = HttpRouter.add(
      "GET",
      "/api",
      Effect.sync(() => {
        handled += 1;

        return HttpServerResponse.text("api");
      })
    ).pipe(Layer.provide(policy.middleware.layer));

    const web = HttpRouter.toWebHandler(
      routes.pipe(Layer.provide(HttpServer.layerServices)),
      {
        disableLogger: true,
      }
    );

    const call = async (path: string, headers: Record<string, string>) =>
      await web.handler(
        new Request(`https://notes.example${path}`, { headers })
      );

    try {
      const allowed = await call("/api", { host: "notes.example" });
      assert.equal(allowed.status, 200);
      assert.equal(handled, 1);

      const refused = await call("/api", { host: "notes.example.evil" });
      assert.equal(refused.status, 403);
      assert.equal(await refused.text(), "Forbidden");
      assert.equal(handled, 1);

      const crossOrigin = await call("/api", {
        host: "notes.example",
        origin: "https://evil.example",
      });

      assert.equal(crossOrigin.status, 403);
      assert.equal(handled, 1);

      const allowedOrigin = await call("/api", {
        host: "notes.example",
        origin: "wtf://app",
      });

      assert.equal(allowedOrigin.status, 200);
      assert.equal(handled, 2);
    } finally {
      await web.dispose();
    }
  });
});
