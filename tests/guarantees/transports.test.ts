import { beforeEach, describe, expect, it } from "@effect/vitest";
import type { Client } from "@modelcontextprotocol/client";
import { Effect, Schema } from "effect";

import * as Action from "../../src/contract/Action.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import { withMcpClient } from "../support/mcp-client.js";
import { mcpRequest, post, withBearer } from "../support/requests.js";
import { serve } from "../support/serve.js";
import { makeTestApp } from "../support/server.js";

let app: ReturnType<typeof makeTestApp>;

const fetchAs = (token: string) => async (request: Request) =>
  await app.handler(withBearer(request, token));

const withMcp = async <A>(
  run: (client: Client) => Promise<A>,
  token = "alice"
) =>
  await withMcpClient(
    {
      fetch: fetchAs(token),
    },
    run
  );

describe("one implementation, both transports", () => {
  beforeEach(() => {
    app = makeTestApp();
  });

  it("uses each concurrent MCP request’s authenticated actor even when metadata names another", async () => {
    const requests = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0 ? "alice" : "bob"
    );

    const results = await Promise.all(
      requests.map(
        async (token) =>
          await withMcp(
            async (client) =>
              await client.callTool({
                name: "whoAmI",
                arguments: {},
                _meta: { actor: { id: "bob", tenantId: "other" } },
              }),
            token
          )
      )
    );

    for (const [i, reply] of results.entries()) {
      const id = requests[i];

      expect(reply.structuredContent).toStrictEqual({
        id,
        tenantId: id === "alice" ? "acme" : "other",
      });
    }
  });

  it("keeps concurrent request actors isolated over HTTP", async () => {
    const tokens = Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0 ? "alice" : "bob"
    );

    const responses = await Promise.all(
      tokens.map(async (token) => {
        const response = await app.handler(
          withBearer(post("/api/whoAmI", {}), token)
        );

        return await response.json();
      })
    );

    expect(responses).toStrictEqual(
      tokens.map((id) => ({ id, tenantId: id === "alice" ? "acme" : "other" }))
    );
  });

  it("uses the documented input error statuses on the MCP endpoint", async () => {
    const call = mcpRequest({
      method: "tools/call",
      params: { name: "double", arguments: { value: "21" } },
      headers: { authorization: "Bearer alice" },
    });

    const unparsed = await app.handler(
      new Request(call, { method: "POST", body: "{" })
    );

    expect(unparsed.status).toBe(200);
    await expect(unparsed.json()).resolves.toMatchObject({
      error: { code: -32_700 },
    });

    for (const type of ["text/plain", undefined]) {
      const untyped = new Request(call, {
        method: "POST",
        body: new Blob([await call.clone().text()]),
      });

      if (type === undefined) {
        untyped.headers.delete("content-type");
      } else {
        untyped.headers.set("content-type", type);
      }

      const refused = await app.handler(untyped);

      expect(refused.status).toBe(415);
      await expect(refused.json()).resolves.toMatchObject({
        error: { code: -32_600 },
      });
    }
  });
});

describe("public and protected actions of one host", () => {
  beforeEach(() => {
    app = makeTestApp();
  });

  it("answers an MCP client that opens with initialize as one that speaks 2026-07-28", async () => {
    for (const negotiation of ["legacy", "auto"] as const) {
      const answered = await withMcpClient(
        { fetch: fetchAs("alice"), negotiation },
        async (client) => {
          const revision = client.getNegotiatedProtocolVersion();
          const { tools } = await client.listTools();

          return {
            revision,
            tools: tools.map((item) => item.name),
            caller: await client.callTool({ name: "whoAmI", arguments: {} }),
          };
        }
      );

      expect([negotiation, answered.revision]).toStrictEqual([
        negotiation,
        negotiation === "legacy" ? "2025-11-25" : "2026-07-28",
      ]);
      expect(answered.tools).toContain("whoAmI");
      expect(answered.caller.structuredContent).toMatchObject({
        id: "alice",
        tenantId: "acme",
      });
    }

    await expect(
      withMcpClient(
        { fetch: app.handler, negotiation: "legacy" },
        async (client) => await client.listTools()
      )
    ).rejects.toThrow("A bearer token is required.");
  });
});

const list = (origin?: string) =>
  mcpRequest({
    method: "tools/list",
    headers: origin === undefined ? {} : { origin },
  });

describe("the MCP endpoint over HTTP", () => {
  it("refuses a browser Origin on an MCP endpoint unless the endpoint lists it", async () => {
    const Ping = Action.make("ping", {
      description: "Answer the caller",
      readOnly: true,
      caller: Action.Anyone,
      success: Schema.String,
    });

    const ping = Action.implement(Ping, () => Effect.succeed("pong"));

    const serveMcp = (allowedOrigins?: readonly string[]) => {
      const web = serve(
        ActionMcp.layerHttp(ping, {
          name: "test",
          version: "0",
          ...(allowedOrigins === undefined ? {} : { allowedOrigins }),
        })
      );

      return web.handler;
    };

    const closed = serveMcp();

    const withoutOrigin = await closed(list());

    expect(withoutOrigin.status).toBe(200);

    const unlisted = await closed(list("http://localhost:3000"));

    expect(unlisted.status).toBe(403);

    const open = serveMcp(["http://localhost:3000"]);
    const allowed = await open(list("http://localhost:3000"));

    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBeNull();

    const anotherOrigin = await open(list("http://localhost:4000"));

    expect(anotherOrigin.status).toBe(403);

    const preflight = await open(
      new Request("http://localhost/mcp", {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:3000",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type,mcp-protocol-version",
        },
      })
    );

    expect(preflight.status).toBe(405);
    expect(preflight.headers.get("allow")).toBe("POST, DELETE");
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });
});
