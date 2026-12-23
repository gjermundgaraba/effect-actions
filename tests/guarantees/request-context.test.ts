import { NodeHttpServer } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { McpServer } from "effect/ai";
import { HttpRouter, HttpServerRequest } from "effect/http";

import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import { httpProtocol } from "../../src/mcp/protocol.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { layer as host } from "../support/app/app.js";
import { actors, CurrentActor } from "../support/app/authorization.js";
import { Http } from "../support/app/binding.js";
import { GetUser, RenameUser, WhoAmI } from "../support/app/contracts.js";
import { userActions } from "../support/app/handlers.js";
import { layer as httpLayer } from "../support/app/http.js";
import { layer as mcpLayer } from "../support/app/mcp.js";
import { Users } from "../support/app/users.js";
import {
  as,
  mcpRequest,
  post,
  rawToolCall,
  rawTextOf,
} from "../support/requests.js";
import { serve } from "../support/serve.js";
import { converse } from "../support/stdio-host.js";

describe("the identity authentication provides", () => {
  const Caller = Action.make("caller", {
    description: "Name the caller.",
    readOnly: true,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const caller = Action.implement(Caller, () =>
    Effect.map(CurrentActor, ({ id }) => id)
  );

  const Public = ActionHttp.make([Caller], { prefix: "/public" });

  const uncovered = Layer.mergeAll(
    ActionHttp.layer(Public, caller),
    ActionMcp.layerHttp(caller, {
      name: "public",
      version: "0",
      path: "/mcp/caller",
    })
  );

  it.effect(
    "wins over a caller provided around Testing.layer, which reaches only the public routes, for handlers and authorizers alike",
    () =>
      Effect.gen(function* () {
        const harness = Testing.layer(Layer.mergeAll(host, uncovered)).pipe(
          Layer.provide(Layer.succeed(CurrentActor, actors.reader))
        );

        const answered = yield* Effect.gen(function* () {
          const http = yield* ActionHttp.client(Http, as("alice"));

          const mcp = yield* ActionMcp.client(
            [WhoAmI, RenameUser],
            as("alice")
          );

          const identities = {
            http: (yield* http.whoAmI()).id,
            mcp: (yield* mcp.whoAmI()).id,
          };

          const renamed = [
            yield* http.renameUser({ id: "1", name: "Bea" }),
            yield* mcp.renameUser({ id: "1", name: "Cy" }),
          ];

          const anonymous = {
            http: yield* Effect.flatMap(ActionHttp.client(Public), (client) =>
              client.caller()
            ),
            mcp: yield* Effect.flatMap(
              ActionMcp.client([Caller], { url: "/mcp/caller" }),
              (client) => client.caller()
            ),
          };

          return { identities, renamed, anonymous };
        }).pipe(Effect.provide(harness));

        expect(answered).toStrictEqual({
          identities: { http: "alice", mcp: "alice" },
          renamed: [
            { id: "1", name: "Bea" },
            { id: "1", name: "Cy" },
          ],
          anonymous: { http: "reader", mcp: "reader" },
        });
      })
  );

  it.effect(
    "wins over an identity provided at a server's startup, so a caller reads its own tenant",
    () =>
      Effect.gen(function* () {
        const server = HttpRouter.serve(host, {
          disableLogger: true,
          disableListenLog: true,
        }).pipe(
          Layer.provide(Layer.succeed(CurrentActor, actors.bob)),
          Layer.provideMerge(NodeHttpServer.layerTest)
        );

        const users = yield* Effect.gen(function* () {
          const http = yield* ActionHttp.client(Http, as("alice"));
          const mcp = yield* ActionMcp.client([GetUser], as("alice"));

          return [
            yield* http.getUser({ id: "1" }),
            yield* mcp.getUser({ id: "1" }),
          ];
        }).pipe(Effect.provide(server));

        expect(users).toStrictEqual([
          { id: "1", name: "Ada" },
          { id: "1", name: "Ada" },
        ]);
      })
  );

  it("never stands in for authentication: a caller presenting no token is refused", async () => {
    const web = serve(
      Layer.mergeAll(httpLayer, mcpLayer).pipe(
        Layer.provide(Layer.succeed(CurrentActor, actors.alice)),
        Layer.provide(Users.layerMemory)
      )
    );

    const overHttp = await web.handler(post("/api/whoAmI"));

    expect(overHttp.status).toBe(401);

    const overMcp = await web.handler(rawToolCall("whoAmI"));

    expect(overMcp.status).toBe(401);
  });
});

describe("the caller of a local surface", () => {
  it.effect(
    "is read per call by one Toolkit, the innermost caller winning",
    () => {
      const binding = ActionToolkit.make(userActions, { contracts: [WhoAmI] });

      return Effect.gen(function* () {
        const tools = yield* binding.toolkit;

        const call = Effect.flatMap(
          tools.handle("whoAmI", {}),
          Stream.runCollect
        );

        expect(
          yield* call.pipe(Effect.provideService(CurrentActor, actors.alice))
        ).toMatchObject([{ result: { id: "alice" } }]);
        expect(
          yield* call.pipe(Effect.provideService(CurrentActor, actors.bob))
        ).toMatchObject([{ result: { id: "bob" } }]);

        expect(
          yield* call.pipe(
            Effect.provideService(CurrentActor, actors.reader),
            Effect.provideService(CurrentActor, actors.alice)
          )
        ).toMatchObject([{ result: { id: "reader" } }]);
      }).pipe(
        Effect.provide(Layer.provideMerge(binding.layer, Users.layerMemory))
      );
    }
  );
});

describe("a value provided per request", () => {
  class Tenant extends Context.Service<Tenant, string>()(
    "request-context/Tenant"
  ) {}

  const Where = Action.make("where", {
    description: "Name the request's tenant.",
    readOnly: true,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const where = Action.implement(Where, () => Tenant);

  const routes = Layer.mergeAll(
    ActionHttp.layer(ActionHttp.make([Where]), where),
    ActionMcp.layerHttp(where, { name: "test", version: "0" })
  );

  const tenantFromHeader = HttpRouter.middleware<{ provides: Tenant }>()(
    (route) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        Effect.provideService(
          route,
          Tenant,
          request.headers["x-tenant"] ?? "none"
        )
      )
  );

  it.each([
    [
      "HttpRouter.provideRequest",
      routes.pipe(HttpRouter.provideRequest(Layer.succeed(Tenant, "request"))),
    ],
    ["router middleware", routes.pipe(Layer.provide(tenantFromHeader.layer))],
  ])(
    "by %s wins over the value the routes were built with",
    async (_, provided) => {
      const web = serve(
        provided.pipe(Layer.provide(Layer.succeed(Tenant, "startup")))
      );

      const http = post("/api/where");
      http.headers.set("x-tenant", "request");

      const mcp = mcpRequest({
        method: "tools/call",
        params: { name: "where", arguments: {} },
        headers: { "x-tenant": "request" },
      });

      const httpResponse = await web.handler(http);

      await expect(httpResponse.json()).resolves.toBe("request");
      await expect(rawTextOf(await web.handler(mcp))).resolves.toBe("request");
    }
  );

  it("reaches a native feature, as it reaches a tool", async () => {
    const web = serve(
      ActionMcp.layerHttp(where, {
        name: "test",
        version: "0",
        features: McpServer.resource({
          uri: "tenant://current",
          name: "Tenant",
          content: Effect.service(Tenant),
        }),
      }).pipe(Layer.provide(tenantFromHeader.layer))
    );

    const response = await web.handler(
      mcpRequest({
        method: "resources/read",
        params: { uri: "tenant://current" },
        headers: { "x-tenant": "request" },
      })
    );

    await expect(response.json()).resolves.toMatchObject({
      result: { contents: [{ uri: "tenant://current", text: "request" }] },
    });
  });

  it.each(["HTTP", "MCP"] as const)(
    "is still the one a handler gives a Toolkit call it makes, over %s",
    async (transport) => {
      class Actor extends Context.Service<Actor, string>()(
        "request-context/Actor"
      ) {}

      const seen: string[] = [];

      const Who = Action.make("who", {
        description: "Record the caller.",
        readOnly: true,
        caller: Actor,
      });

      const who = Action.implement(
        Who,
        () =>
          Effect.flatMap(Actor, (actor) =>
            Effect.sync(() => seen.push(`handler: ${actor}`))
          ),
        {
          authorize: () =>
            Effect.flatMap(Actor, (actor) =>
              Effect.sync(() => {
                seen.push(`authorizer: ${actor}`);
              })
            ),
        }
      );

      const tools = ActionToolkit.make(who);

      const Chat = Action.make("chat", {
        description: "Call a tool as a narrower delegate of the caller.",
        readOnly: true,
        caller: Action.Anyone,
      });

      const chat = Action.implement(
        Chat,
        Effect.map(
          tools.toolkit,
          (toolkit) => () =>
            Effect.flatMap(Actor, (actor) =>
              toolkit
                .handle("who", {})
                .pipe(
                  Effect.flatMap(Stream.runDrain),
                  Effect.orDie,
                  Effect.provideService(Actor, `delegate of ${actor}`)
                )
            )
        )
      );

      const identify = HttpRouter.middleware<{ provides: Actor }>()((route) =>
        Effect.provideService(route, Actor, "alice")
      );

      const chatRoutes =
        transport === "HTTP"
          ? ActionHttp.layer(ActionHttp.make([Chat]), chat)
          : ActionMcp.layerHttp(chat, { name: "test", version: "0" });

      const web = serve(
        chatRoutes.pipe(
          Layer.provide(tools.layer),
          Layer.provide(identify.layer)
        )
      );

      const response = await web.handler(
        transport === "HTTP" ? post("/api/chat") : rawToolCall("chat")
      );

      expect(response.status).toBe(200);
      expect(seen).toStrictEqual([
        "authorizer: delegate of alice",
        "handler: delegate of alice",
      ]);
    }
  );
});

describe("what the routes were built with", () => {});

describe("over stdio", () => {
  it.effect(
    "gives a tool call the identity the host provides around runStdio",
    () =>
      Effect.gen(function* () {
        class Actor extends Context.Service<Actor, string>()(
          "request-context/StdioActor"
        ) {}

        const Who = Action.make("who", {
          description: "Name the caller.",
          readOnly: true,
          caller: Actor,
          success: Schema.String,
        });

        const authorized: string[] = [];

        const who = Action.implement(Who, () => Actor, {
          authorize: () =>
            Effect.flatMap(Actor, (actor) =>
              Effect.sync(() => {
                authorized.push(actor);
              })
            ),
        });

        const [answer] = yield* converse(
          ActionMcp.runStdio(who, { name: "test", version: "0" }).pipe(
            Effect.provideService(Actor, "host")
          ),
          httpProtocol.protocolVersion,
          [{ method: "tools/call", params: { name: "who", arguments: {} } }]
        );

        expect(JSON.parse(answer ?? "")).toMatchObject({
          result: { content: [{ type: "text", text: "host" }] },
        });
        expect(authorized).toStrictEqual(["host"]);
      })
  );
});
