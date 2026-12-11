import { NodeHttpServer } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Effect,
  ErrorReporter,
  Layer,
  Option,
  Redacted,
  References,
  Schema,
  Stream,
  Tracer,
} from "effect";
import { McpServer } from "effect/ai";
import type { HttpClient } from "effect/http";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import { httpProtocol } from "../../src/mcp/protocol.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import type { Served } from "../../src/testing/memory.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { layer as host } from "../support/app/app.js";
import { actors, CurrentActor } from "../support/app/authorization.js";
import { Http } from "../support/app/binding.js";
import {
  GetUser,
  RenameUser,
  Status,
  WhoAmI,
} from "../support/app/contracts.js";
import { status, userActions } from "../support/app/handlers.js";
import { layer as httpLayer } from "../support/app/http.js";
import { layer as mcpLayer } from "../support/app/mcp.js";
import { Users } from "../support/app/users.js";
import { recorder } from "../support/reporter.js";
import {
  as,
  mcpRequest,
  post,
  rawToolCall,
  send,
  rawTextOf,
} from "../support/requests.js";
import { serve, serveWithContext } from "../support/serve.js";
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
    "is read per call by Action.client, and a public selection needs none",
    () =>
      Effect.gen(function* () {
        const client = yield* Action.client(userActions, {
          contracts: [GetUser, WhoAmI],
        });

        const whoAmI = client.whoAmI();

        expect(
          yield* whoAmI.pipe(Effect.provideService(CurrentActor, actors.alice))
        ).toStrictEqual({
          id: "alice",
          tenantId: "acme",
        });
        expect(
          yield* whoAmI.pipe(Effect.provideService(CurrentActor, actors.bob))
        ).toStrictEqual({
          id: "bob",
          tenantId: "other",
        });

        expect(
          yield* client
            .getUser({ id: "1" })
            .pipe(Effect.provideService(CurrentActor, actors.bob))
        ).toStrictEqual({ id: "1", name: "Grace" });

        const open = yield* Action.client([status, userActions], {
          contracts: [Status],
        });

        expect(yield* open.status()).toStrictEqual({
          service: "effect-actions",
          users: 2,
        });
      }).pipe(Effect.provide(Users.layerMemory))
  );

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

describe("what the routes were built with", () => {
  const Level = Action.make("level", {
    description: "Name the current log level.",
    readOnly: true,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const Boom = Action.make("boom", {
    description: "Die.",
    readOnly: false,
    caller: Action.Anyone,
  });

  it("fills in a reference a request lacks, but never the log level an MCP client asks for", async () => {
    const level = Action.implement(Level, () =>
      Effect.service(References.CurrentLogLevel)
    );

    const web = serve(
      Layer.mergeAll(
        ActionHttp.layer(ActionHttp.make([Level]), level),
        ActionMcp.layerHttp(level, { name: "test", version: "0" })
      ).pipe(Layer.provide(Layer.succeed(References.CurrentLogLevel, "Warn")))
    );

    const call = async (meta: { readonly [key: string]: Schema.Json }) =>
      await web.handler(
        mcpRequest({
          method: "tools/call",
          params: { name: "level", arguments: {}, _meta: meta },
        })
      );

    const levelResponse = await web.handler(post("/api/level"));

    await expect(levelResponse.json()).resolves.toBe("Warn");
    await expect(rawTextOf(await call({}))).resolves.toBe("Warn");
    await expect(
      rawTextOf(await call({ "io.modelcontextprotocol/logLevel": "debug" }))
    ).resolves.toBe("Debug");
  });

  it.effect.each(["HTTP", "MCP"] as const)(
    "yields to what the server runs in, unless HttpRouter.provideRequest gives it to its requests, a reference and the log level alike, over %s",
    (transport) =>
      Effect.gen(function* () {
        const Stage = Context.Reference<string>("request-context/Stage", {
          defaultValue: () => "default",
        });

        const Probe = Action.make("probe", {
          description: "Name the stage and the log level.",
          readOnly: true,
          caller: Action.Anyone,
          success: { stage: Schema.String, level: Schema.String },
        });

        const probe = Action.implement(Probe, () =>
          Effect.all({
            stage: Effect.service(Stage),
            level: Effect.service(References.CurrentLogLevel),
          })
        );

        const bindings = {
          "/built": ActionHttp.make([Probe], { prefix: "/built" }),
          "/scoped": ActionHttp.make([Probe], { prefix: "/scoped" }),
        };

        const surface = (path: keyof typeof bindings) =>
          transport === "HTTP"
            ? ActionHttp.layer(bindings[path], probe)
            : ActionMcp.layerHttp(probe, { name: "test", version: "0", path });

        const routes = Layer.mergeAll(
          surface("/built").pipe(Layer.provide(Layer.succeed(Stage, "built"))),
          surface("/scoped").pipe(
            HttpRouter.provideRequest(
              Layer.mergeAll(
                Layer.succeed(Stage, "scoped"),
                Layer.succeed(References.CurrentLogLevel, "Debug")
              )
            )
          )
        );

        const probeAt = (path: keyof typeof bindings) =>
          transport === "HTTP"
            ? Effect.flatMap(ActionHttp.client(bindings[path]), (client) =>
                client.probe()
              )
            : Effect.flatMap(ActionMcp.client([Probe], { url: path }), (mcp) =>
                mcp.probe()
              );

        const answers = yield* Effect.all([
          probeAt("/built"),
          probeAt("/scoped"),
        ]).pipe(
          Effect.provide(Testing.layer(routes)),
          Effect.provideService(Stage, "server"),
          Effect.provideService(References.CurrentLogLevel, "Warn")
        );

        expect(answers).toStrictEqual([
          { stage: "server", level: "Warn" },
          { stage: "scoped", level: "Debug" },
        ]);
      })
  );

  class Gone extends Schema.TaggedError<
    Gone,
    { readonly brand: unique symbol }
  >()("Gone", {}) {}

  const Find = Action.make("find", {
    description: "Fail as declared.",
    readOnly: true,
    caller: Action.Anyone,
    error: Gone,
  });

  const failing = Action.implement([Boom, Find], {
    boom: () => Effect.die(new Error("boom")),
    find: () => Effect.fail(new Gone()),
  });

  const failingOver: Record<
    "HTTP" | "MCP" | "RPC",
    {
      readonly routes: Layer.Layer<never, Error, Served>;
      readonly call: (
        name: "boom" | "find"
      ) => Effect.Effect<unknown, Error, HttpClient.HttpClient>;
    }
  > = {
    HTTP: {
      routes: ActionHttp.layer(ActionHttp.make([Boom, Find]), failing),
      call: (name) => Effect.suspend(() => send(post(`/api/${name}`))),
    },
    MCP: {
      routes: ActionMcp.layerHttp(failing, { name: "test", version: "0" }),
      call: (name) => Effect.suspend(() => send(rawToolCall(name))),
    },
    RPC: {
      routes: ActionRpc.layer(ActionRpc.make([Boom, Find]), failing).pipe(
        Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
        Layer.provide(RpcSerialization.layerJson)
      ),
      call: (name) =>
        Effect.flatMap(
          ActionRpc.client(ActionRpc.make([Boom, Find])),
          (client) => Effect.exit(client[name]())
        ).pipe(
          Effect.scoped,
          Effect.provide(
            RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
              Layer.provide(RpcSerialization.layerJson)
            )
          )
        ),
    },
  };

  it.effect.each(["HTTP", "MCP", "RPC"] as const)(
    "reports a handler's defect to their error reporters, once, over %s",
    (transport) =>
      Effect.gen(function* () {
        const reported: string[] = [];
        const { routes, call } = failingOver[transport];

        yield* call("boom").pipe(
          Effect.provide(
            Testing.layer(
              routes.pipe(
                Layer.provide(ErrorReporter.layer([recorder(reported)]))
              )
            )
          )
        );

        expect(reported).toStrictEqual([
          expect.stringContaining("Error: boom"),
        ]);
      })
  );

  it.effect.each(["HTTP", "MCP", "RPC"] as const)(
    "reports a defect to the server's error reporters over the layer's, over %s",
    (transport) =>
      Effect.gen(function* () {
        const layer: string[] = [];
        const server: string[] = [];
        const { routes, call } = failingOver[transport];

        yield* call("boom").pipe(
          Effect.provide(
            Testing.layer(
              routes.pipe(Layer.provide(ErrorReporter.layer([recorder(layer)])))
            ).pipe(
              Layer.provide(
                ErrorReporter.layer([
                  ErrorReporter.make(({ error }) => {
                    server.push(String(error));
                  }),
                ])
              )
            )
          )
        );

        expect(layer).toStrictEqual([]);
        expect(server).toStrictEqual(["Error: boom"]);
      })
  );

  it.effect.each([
    ["HTTP", [expect.stringContaining("Gone")]],
    ["MCP", []],
    ["RPC", []],
  ] as const)(
    "reports a declared failure over HTTP, as Effect's HttpApi does, and not over MCP or RPC (%s)",
    ([transport, expected]) =>
      Effect.gen(function* () {
        const reported: string[] = [];
        const { routes, call } = failingOver[transport];

        yield* call("find").pipe(
          Effect.provide(
            Testing.layer(
              routes.pipe(
                Layer.provide(ErrorReporter.layer([recorder(reported)]))
              )
            )
          )
        );

        expect(reported).toStrictEqual(expected);
      })
  );

  it.effect(
    "gives a reporter a declared failure and an undecodable input as Info over HTTP, never a refusal, a refused credential or a failure of a class marked ignored",
    () => {
      class Hidden extends Schema.TaggedError<
        Hidden,
        { readonly brand: unique symbol }
      >()("Hidden", {}) {
        override readonly [ErrorReporter.ignore] = true;
      }

      const Hide = Action.make("hide", {
        description: "Fail with a class marked ignored.",
        readOnly: true,
        caller: Action.Anyone,
        error: Hidden,
      });

      const Take = Action.make("take", {
        description: "Take a number.",
        readOnly: true,
        caller: Action.Anyone,
        input: { n: Schema.Finite },
      });

      const Guard = Action.make("guard", {
        description: "Refuse its caller.",
        readOnly: true,
        caller: CurrentActor,
      });

      const Refuse = Action.make("refuse", {
        description: "Refuse anyone.",
        readOnly: true,
        caller: Action.Anyone,
      });

      const Key = Authentication.make("reporting.Key", CurrentActor, {
        principal: (actor) => actor.id,
        security: {
          key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
        },
      });

      const actions = [Find, Hide, Take, Refuse, Guard] as const;

      const implemented = Action.implement(
        actions,
        {
          find: () => Effect.fail(new Gone()),
          hide: () => Effect.fail(new Hidden()),
          take: () => Effect.void,
          refuse: () => Effect.fail(new Action.Forbidden()),
          guard: () => Effect.fail(new Action.Forbidden()),
        },
        { authorize: Action.allowAll }
      );

      const given: string[] = [];

      const reporter = ErrorReporter.make(({ cause, severity }) => {
        given.push(`${severity}: ${Cause.pretty(cause)}`);
      });

      return Effect.gen(function* () {
        const statuses = yield* Effect.forEach(
          [
            post("/api/find"),
            post("/api/hide"),
            post("/api/take"),
            post("/api/refuse"),
            ...["unknown", "alice"].map((key) => {
              const request = post("/api/guard");
              request.headers.set("x-api-key", key);

              return request;
            }),
          ],
          (request) => Effect.map(send(request), (response) => response.status)
        );

        expect(statuses).toStrictEqual([422, 422, 400, 403, 401, 403]);
        expect(given).toStrictEqual([
          expect.stringMatching(/^Info: [^]*Gone/u),
          expect.stringMatching(/^Info: [^]*InvalidInput/u),
        ]);
      }).pipe(
        Effect.provide(
          Testing.layer(
            ActionHttp.layer(
              ActionHttp.make(actions, { authentication: Key }),
              implemented
            ).pipe(
              Layer.provide(
                Authentication.layer(Key, ({ credential }) =>
                  Redacted.value(credential) === "alice"
                    ? Effect.succeed(actors.alice)
                    : Effect.fail(new Action.Unauthenticated())
                )
              ),
              Layer.provide(ErrorReporter.layer([reporter]))
            )
          )
        )
      );
    }
  );

  it("answers a success that does not encode with an empty 500, reported once, over HTTP", async () => {
    const reported: string[] = [];

    const Count = Action.make("count", {
      description: "Count.",
      readOnly: true,
      caller: Action.Anyone,
      success: Schema.Finite,
    });

    const count = Action.implement(Count, () => Effect.succeed(Infinity));

    const web = serve(
      ActionHttp.layer(ActionHttp.make([Count]), count).pipe(
        Layer.provide(ErrorReporter.layer([recorder(reported)]))
      )
    );

    const response = await web.handler(post("/api/count"));

    expect(response.status).toBe(500);
    await expect(response.text()).resolves.toBe("");
    expect(reported).toStrictEqual([
      expect.stringContaining("Expected a finite number"),
    ]);
  });

  it.each(["HTTP", "MCP"] as const)(
    "never replaces the request span as the action span's parent, over %s",
    async (transport) => {
      const parents = new Map<string, string | undefined>();

      const tracer = Tracer.make({
        span(options) {
          const parent = Option.getOrUndefined(options.parent);

          parents.set(
            options.name,
            parent?._tag === "Span" ? parent.name : undefined
          );

          return Tracer.nativeTracer.span(options);
        },
      });

      const level = Action.implement(Level, () => Effect.succeed("ok"));

      const routes =
        transport === "HTTP"
          ? ActionHttp.layer(ActionHttp.make([Level]), level)
          : ActionMcp.layerHttp(level, { name: "test", version: "0" });

      const web = serveWithContext(routes.pipe(Layer.withSpan("startup")));
      const context = Context.make(Tracer.Tracer, tracer);

      await web.handler(
        transport === "HTTP" ? post("/api/level") : rawToolCall("level"),
        context
      );

      expect(parents.get("level")).toMatch(
        transport === "HTTP" ? /^POST$/u : /^tools\/call /u
      );
    }
  );
});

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
