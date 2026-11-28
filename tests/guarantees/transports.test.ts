import { beforeEach, describe, expect, it } from "@effect/vitest";
import { InsufficientScopeError } from "@modelcontextprotocol/client";
import type { Client } from "@modelcontextprotocol/client";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { HttpClient, HttpClientRequest } from "effect/http";
import { OpenApi } from "effect/http-api";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import { Http } from "../support/app/binding.js";
import { UserNotFound } from "../support/app/contracts.js";
import { withMcpClient } from "../support/mcp-client.js";
import {
  mcpRequest,
  post,
  rawTextOf,
  withBearer,
} from "../support/requests.js";
import { httpClient, serve } from "../support/serve.js";
import { makeTestApp } from "../support/server.js";

let app: ReturnType<typeof makeTestApp>;

const protectedResourceChallenge =
  'Bearer scope="users:read", resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/mcp"';

const get = (path: string) => new Request(`http://localhost${path}`);

const authenticatedFetch = (token: string) => async (request: Request) => {
  request.headers.set("authorization", `Bearer ${token}`);

  return await app.handler(request);
};

const withMcp = async <A>(
  run: (client: Client) => Promise<A>,
  token = "alice"
) =>
  await withMcpClient(
    {
      fetch: authenticatedFetch(token),
    },
    run
  );

const tool = async (name: string, args: Schema.JsonObject, token = "alice") =>
  await withMcp(
    async (client) => await client.callTool({ name, arguments: args }),
    token
  );

const as = (token?: string) =>
  httpClient(
    Http,
    app.handler,
    token === undefined
      ? {}
      : {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(token)
          ),
        }
  );

describe("one implementation, both transports", () => {
  beforeEach(() => {
    app = makeTestApp();
  });

  it("exposes schemas and MCP tools from the same contracts", async () => {
    const reply = await withMcp(async (client) => await client.listTools());
    expect(reply.tools.map((item) => item.name)).toStrictEqual([
      "status",
      "getUser",
      "renameUser",
      "whoAmI",
      "listChanges",
      "double",
    ]);
    const double = reply.tools.find((item) => item.name === "double");
    expect(double?.inputSchema.properties).toStrictEqual({
      value: { type: "string" },
    });
    expect(double?.outputSchema).toStrictEqual({ type: "number" });
  });

  it("decodes input transforms on both transports; MCP sends the encoded result itself", async () => {
    const http = await app.handler(
      withBearer(post("/api/double", { value: "21" }), "alice")
    );

    await expect(http.json()).resolves.toBe(42);
    const reply = await tool("double", { value: "21" });
    expect(reply.isError).toBe(false);
    expect(reply.structuredContent).toBe(42);
    expect(reply.content).toStrictEqual([{ type: "text", text: "42" }]);
  });

  it("a write through MCP is immediately visible through HTTP", async () => {
    const reply = await tool("renameUser", { id: "1", name: "Lovelace" });
    expect(reply.isError).toBe(false);

    const response = await app.handler(
      withBearer(post("/api/getUser", { id: "1" }), "alice")
    );

    await expect(response.json()).resolves.toStrictEqual({
      id: "1",
      name: "Lovelace",
    });

    const other = await app.handler(
      withBearer(post("/api/getUser", { id: "1" }), "bob")
    );

    await expect(other.json()).resolves.toStrictEqual({
      id: "1",
      name: "Grace",
    });
  });

  it("serves domain errors structured over HTTP and as text over MCP, an error without a message as its encoding", async () => {
    const http = await app.handler(
      withBearer(post("/api/getUser", { id: "missing" }), "alice")
    );

    expect(http.status).toBe(404);

    const encoded = Schema.encodeSync(UserNotFound)(
      new UserNotFound({ id: "missing" })
    );

    await expect(http.json()).resolves.toStrictEqual(encoded);
    const reply = await tool("getUser", { id: "missing" });
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toBeUndefined();
    expect(reply.content).toStrictEqual([
      { type: "text", text: JSON.stringify(encoded) },
    ]);
  });

  it("the host's authorization runs on every call; discovery is not filtered per actor", async () => {
    const reply = await withMcp(
      async (client) => await client.listTools(),
      "reader"
    );

    expect(reply.tools.map((item) => item.name)).toContain("renameUser");

    const denied = tool(
      "renameUser",
      { id: "1", name: "unauthorized" },
      "reader"
    );

    await expect(denied).rejects.toBeInstanceOf(InsufficientScopeError);
    await expect(denied).rejects.toMatchObject({
      requiredScope: "users:write",
      resourceMetadataUrl: new URL(
        "http://localhost:3000/.well-known/oauth-protected-resource/mcp"
      ),
      errorDescription: "Requires users:write.",
    });

    const forbiddenBody = Schema.encodeSync(Action.Forbidden)(
      new Action.Forbidden({
        message: "Requires users:write.",
        scopes: ["users:write"],
      })
    );

    const forbidden = await app.handler(
      withBearer(
        post("/api/renameUser", { id: "1", name: "unauthorized" }),
        "reader"
      )
    );

    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("www-authenticate")).toBe(
      'Bearer error="insufficient_scope", scope="users:write", resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/mcp", error_description="Requires users:write."'
    );
    await expect(forbidden.json()).resolves.toStrictEqual(forbiddenBody);

    const getUserResponse = await app.handler(
      withBearer(post("/api/getUser", { id: "1" }), "alice")
    );

    await expect(getUserResponse.json()).resolves.toStrictEqual({
      id: "1",
      name: "Ada",
    });
  });

  it("keeps concurrent request actors isolated over MCP", async () => {
    const requests = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0 ? "alice" : "bob"
    );

    const results = await Promise.all(
      requests.map(async (token) => await tool("whoAmI", {}, token))
    );

    for (const [i, reply] of results.entries()) {
      const id = requests[i];
      expect(reply.structuredContent).toStrictEqual({
        id,
        tenantId: id === "alice" ? "acme" : "other",
      });
    }
  });

  it("never derives authority from action arguments or MCP metadata", async () => {
    const args = {
      id: "1",
      actor: { id: "bob", tenantId: "other" },
      tenantId: "other",
    };

    const result = await tool("getUser", args);

    expect(result.isError).toBe(true);

    const spoof = await withMcp(
      async (client) =>
        await client.callTool({
          name: "getUser",
          arguments: { id: "1" },
          _meta: { actor: { id: "bob", tenantId: "other" } },
        })
    );

    expect(spoof.structuredContent).toStrictEqual({ id: "1", name: "Ada" });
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

  it("authenticates both transports before execution", async () => {
    for (const path of ["/api/getUser", "/mcp"]) {
      const response = await app.handler(
        new Request(`http://localhost${path}`, { method: "POST" })
      );

      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        protectedResourceChallenge
      );
      await expect(response.json()).resolves.toStrictEqual(
        Schema.encodeSync(Action.Unauthenticated)(
          new Action.Unauthenticated({ message: "A bearer token is required." })
        )
      );
    }

    const getUserResponse = await app.handler(
      withBearer(post("/api/getUser", { id: "1" }), "toString")
    );

    expect(getUserResponse.status).toBe(401);
  });

  it("rejects untrusted hosts and browser origins in the test host", async () => {
    const foreign = new Request("http://evil.example/api/getUser", {
      method: "POST",
      headers: { authorization: "Bearer alice" },
    });

    const foreignHost = await app.handler(foreign);

    expect(foreignHost.status).toBe(403);

    const foreignPublic = new Request(
      "http://attacker.example/api/status",
      post("/api/status", {})
    );

    const foreignHostPublic = await app.handler(foreignPublic);

    expect(foreignHostPublic.status).toBe(403);

    const discovery = async (host: string) =>
      await app.handler(
        new Request(`http://${host}/.well-known/oauth-protected-resource/mcp`)
      );

    const foreignDiscovery = await discovery("attacker.example");

    expect(foreignDiscovery.status).toBe(403);

    const localDiscovery = await discovery("localhost");

    expect(localDiscovery.status).toBe(200);

    const crossOrigin = withBearer(post("/api/getUser", { id: "1" }), "alice");
    crossOrigin.headers.set("origin", "https://evil.example");

    const crossOriginResponse = await app.handler(crossOrigin);

    expect(crossOriginResponse.status).toBe(403);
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

  it("derives OpenAPI request/response contracts, including declared errors", async () => {
    const schema = Schema.Struct({
      openapi: Schema.String,
      paths: Schema.JsonObject,
      components: Schema.Struct({ schemas: Schema.JsonObject }),
    });

    const openapiJsonResponse = await app.handler(
      withBearer(get("/api/openapi.json"), "alice")
    );

    const document = Schema.decodeUnknownSync(schema)(
      await openapiJsonResponse.json()
    );

    expect(document.openapi).toBe("3.1.0");
    expect(Object.keys(document.paths)).toStrictEqual([
      "/api/status",
      "/api/getUser",
      "/api/renameUser",
      "/api/double",
      "/api/whoAmI",
    ]);
    expect(document.paths["/api/getUser"]).toMatchObject({
      post: {
        operationId: "getUser",
        tags: ["api"],
        requestBody: {
          content: {
            "application/json": {
              schema: { properties: { id: { type: "string" } } },
            },
          },
        },
        responses: { "200": {} },
      },
    });

    expect(document.paths["/api/double"]).toMatchObject({
      post: {
        requestBody: {
          content: {
            "application/json": {
              schema: { properties: { value: { type: "string" } } },
            },
          },
        },
      },
    });

    const doubleOperation = OpenApi.fromApi(Http.api).paths?.["/api/double"]
      ?.post;

    expect(doubleOperation?.operationId).toBe("double");
    expect(doubleOperation?.responses).not.toHaveProperty("404");
  });
});

describe("public and protected actions of one host", () => {
  beforeEach(() => {
    app = makeTestApp();
  });

  it("serves status and the document without credentials, the user actions only with them", async () => {
    const status = await app.handler(post("/api/status", {}));
    expect(status.status).toBe(200);
    await expect(status.json()).resolves.toStrictEqual({
      service: "effect-actions",
      users: 2,
    });

    const document = await app.handler(get("/api/openapi.json"));
    expect(document.status).toBe(200);
    await expect(document.json()).resolves.toStrictEqual(
      OpenApi.fromApi(Http.api)
    );

    const unauthenticated = await app.handler(post("/api/whoAmI", {}));
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("www-authenticate")).toBe(
      protectedResourceChallenge
    );

    const whoAmIResponse = await app.handler(
      withBearer(post("/api/whoAmI", {}), "alice")
    );

    expect(whoAmIResponse.status).toBe(200);
  });

  it("documents the bearer scheme on every route but status, for Swagger UI too", async () => {
    const document = OpenApi.fromApi(Http.api);

    expect(document.components.securitySchemes).toStrictEqual({
      "example.Login": { type: "http", scheme: "Bearer" },
    });
    expect(
      Object.fromEntries(
        Object.entries(document.paths).map(([path, item]) => [
          path,
          item.post?.security,
        ])
      )
    ).toStrictEqual({
      "/api/status": [],
      "/api/getUser": [{ "example.Login": [] }],
      "/api/renameUser": [{ "example.Login": [] }],
      "/api/double": [{ "example.Login": [] }],
      "/api/whoAmI": [{ "example.Login": [] }],
    });

    const docsResponse = await app.handler(get("/docs"));

    await expect(docsResponse.text()).resolves.toContain(
      '"securitySchemes":{"example.Login":{"type":"http","scheme":"Bearer"}}'
    );
  });

  it.effect(
    "calls every action through one flat client, which decodes the built-in refusals",
    () =>
      Effect.gen(function* () {
        const client = yield* as("alice");

        const result = {
          status: yield* client.status(),
          identity: yield* client.whoAmI(),
          unauthenticated: yield* Effect.flip((yield* as()).whoAmI()),
          forbidden: yield* Effect.flip(
            (yield* as("reader")).renameUser({ id: "1", name: "Reader" })
          ),
        };

        expect(result.status.users).toBe(2);
        expect(result.identity).toStrictEqual({
          id: "alice",
          tenantId: "acme",
        });
        expect(result.unauthenticated).toBeInstanceOf(Action.Unauthenticated);
        expect(result.unauthenticated).toMatchObject({
          message: "A bearer token is required.",
        });
        expect(result.forbidden).toBeInstanceOf(Action.Forbidden);
        expect(result.forbidden).toMatchObject({
          message: "Requires users:write.",
        });
      })
  );

  it("answers an MCP client that opens with initialize as one that speaks 2026-07-28", async () => {
    for (const negotiation of ["legacy", "auto"] as const) {
      const answered = await withMcpClient(
        { fetch: authenticatedFetch("alice"), negotiation },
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

  it("serves one MCP endpoint whose public tools answer anyone, its protected ones only the signed in", async () => {
    const tools = await withMcpClient(
      { fetch: app.handler },
      async (client) => await client.listTools()
    );

    expect(tools.tools.map((item) => item.name)).toContain("whoAmI");

    const status = await withMcpClient(
      { fetch: app.handler },
      async (client) => await client.callTool({ name: "status", arguments: {} })
    );

    expect(status.structuredContent).toStrictEqual({
      service: "effect-actions",
      users: 2,
    });

    const anonymous = await app.handler(
      mcpRequest({
        method: "tools/call",
        params: { name: "whoAmI", arguments: {} },
      })
    );

    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toBe(
      protectedResourceChallenge
    );

    const result = await tool("whoAmI", {});

    expect(result.structuredContent).toStrictEqual({
      id: "alice",
      tenantId: "acme",
    });
  });

  it("serves an MCP-only action as a tool, sharing state with the HTTP actions", async () => {
    const listChangesResponse = await app.handler(
      withBearer(post("/api/listChanges", {}), "alice")
    );

    expect(listChangesResponse.status).toBe(404);
    await app.handler(
      withBearer(post("/api/renameUser", { id: "1", name: "Augusta" }), "alice")
    );

    const changes = await tool("listChanges", {});
    expect(changes.structuredContent).toStrictEqual({
      changes: [{ actorId: "alice", userId: "1", name: "Augusta" }],
    });

    const result = await tool("listChanges", {}, "bob");

    expect(result.structuredContent).toStrictEqual({
      changes: [],
    });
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

  it("runs an endpoint's authentication before the native MCP Origin check", async () => {
    class Identity extends Context.Service<Identity, string>()(
      "origin/Identity"
    ) {}

    const Login = Authentication.make("origin.Login", Identity, {
      principal: (identity) => identity,
    });

    const Who = Action.make("who", {
      description: "The caller",
      readOnly: true,
      caller: Identity,
      success: Schema.String,
    });

    let authentications = 0;

    const verify = (token: Redacted.Redacted) =>
      Effect.suspend(() => {
        authentications += 1;

        return Redacted.value(token) === "accepted"
          ? Effect.succeed("caller")
          : Effect.fail(new Action.Unauthenticated());
      });

    const web = serve(
      ActionMcp.layerHttp(
        Action.implement(Who, () => Identity, { authorize: Action.allowAll }),
        {
          name: "origin-order",
          version: "0",
          allowedOrigins: ["https://allowed.example"],
          authentication: Login,
        }
      ).pipe(Layer.provide(Authentication.layer(Login, verify)))
    );

    const rejected = await web.handler(
      mcpRequest({
        method: "tools/list",
        headers: {
          origin: "https://disallowed.example",
          authorization: "Bearer rejected",
        },
      })
    );

    expect(rejected.status).toBe(401);
    expect(authentications).toBe(1);

    const authenticated = await web.handler(
      mcpRequest({
        method: "tools/list",
        headers: {
          origin: "https://disallowed.example",
          authorization: "Bearer accepted",
        },
      })
    );

    expect(authenticated.status).toBe(403);
    expect(authentications).toBe(2);
  });

  it("supplies the native request context to handlers without a router requirement, at the default /mcp path", async () => {
    const ClientName = Action.make("client", {
      description: "The connected client's declared name",
      readOnly: false,
      caller: Action.Anyone,
      success: Schema.String,
    });

    const clientName = Action.implement(ClientName, () =>
      Effect.map(
        McpSchema.McpRequestContext,
        (context) => context.clientInfo?.name ?? "anonymous"
      )
    );

    const web = serve(
      ActionMcp.layerHttp(clientName, { name: "test", version: "0" })
    );

    const result = await web.handler(
      mcpRequest({
        method: "tools/call",
        params: {
          name: "client",
          arguments: {},
          _meta: {
            "io.modelcontextprotocol/clientInfo": {
              name: "probe",
              version: "0",
            },
          },
        },
      })
    );

    await expect(rawTextOf(result)).resolves.toBe("probe");
  });
});
