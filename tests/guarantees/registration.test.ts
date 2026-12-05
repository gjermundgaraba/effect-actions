import { assert, describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Function,
  JsonPointer,
  Layer,
  Predicate,
  Schema,
} from "effect";
import { AiError, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpRouter } from "effect/http";
import { HttpApiSchema, OpenApi } from "effect/http-api";

import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import {
  endSession,
  initializeParams,
  mcpRequest,
  post,
  rawToolCall,
  send,
  sessionRequest,
  valueOf,
} from "../support/requests.js";
import { serve } from "../support/serve.js";
import type { Handler } from "../support/serve.js";
import { makeTestHttp, makeTestMcp } from "../support/server.js";

describe("MCP protocol revisions", () => {
  it("serves MCP 2026-07-28, 2025-11-25 and 2025-06-18 over HTTP and passes the native server options through", async () => {
    const web = serve(
      ActionMcp.layerHttp([], {
        name: "configured",
        version: "0",
        path: "/mcp",
        description: "A configured server",
        websiteUrl: "https://example.com",
        icons: [new McpSchema.Icon({ src: "https://example.com/icon.png" })],
        extensions: { "io.example/extension": {} },
      })
    );

    const discovered = await web.handler(
      mcpRequest({ method: "server/discover" })
    );

    expect(discovered.status).toBe(200);
    await expect(discovered.json()).resolves.toMatchObject({
      result: {
        _meta: {
          "io.modelcontextprotocol/serverInfo": {
            name: "configured",
            version: "0",
            description: "A configured server",
            websiteUrl: "https://example.com",
            icons: [{ src: "https://example.com/icon.png" }],
          },
        },
        supportedVersions: ["2026-07-28", "2025-11-25", "2025-06-18"],
        capabilities: { extensions: { "io.example/extension": {} } },
      },
    });

    for (const protocolVersion of ["2025-11-25", "2025-06-18"]) {
      const initialized = await web.handler(
        sessionRequest({
          method: "initialize",
          params: { ...initializeParams, protocolVersion },
        })
      );

      expect(initialized.status).toBe(200);
      expect(initialized.headers.get("mcp-session-id")).toStrictEqual(
        expect.any(String)
      );
      await expect(initialized.json()).resolves.toMatchObject({
        result: {
          protocolVersion,
          serverInfo: { name: "configured", version: "0" },
        },
      });
    }

    const tooOld = await web.handler(
      sessionRequest({
        method: "initialize",
        params: { ...initializeParams, protocolVersion: "2024-11-05" },
      })
    );

    await expect(tooOld.json()).resolves.toMatchObject({
      result: { protocolVersion: "2025-11-25" },
    });
  });

  it("keeps a session of a 2025 revision until its client ends it", async () => {
    const web = serve(
      ActionMcp.layerHttp([], { name: "sessions", version: "0" })
    );

    const initialized = await web.handler(
      sessionRequest({ method: "initialize", params: initializeParams })
    );

    const session = initialized.headers.get("mcp-session-id") ?? "";

    const listed = await web.handler(
      sessionRequest({ method: "tools/list", session })
    );

    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject({
      result: { tools: [] },
    });

    const withoutSession = await web.handler(
      sessionRequest({ method: "tools/list" })
    );

    expect(withoutSession.status).toBe(400);

    const ended = await web.handler(endSession(session));

    expect(ended.status).toBe(204);

    const listedAfterEnd = await web.handler(
      sessionRequest({ method: "tools/list", session })
    );

    expect(listedAfterEnd.status).toBe(404);

    const endedAgain = await web.handler(endSession(session));

    expect(endedAgain.status).toBe(404);
  });

  it.each([
    ["2025-11-25", "result"],
    ["2025-06-18", "error"],
  ] as const)(
    "answers a session of %s over HTTP in that revision's shapes, as stdio does",
    async (protocolVersion, refusal) => {
      const read = { readOnly: true, caller: Action.Anyone } as const;

      const Ready = Action.make("ready", {
        ...read,
        description: "Ready",
        success: { ready: Schema.Boolean },
      });

      const Count = Action.make("count", {
        ...read,
        description: "Count",
        input: { from: Schema.Finite },
        success: Schema.Finite,
      });

      const web = serve(
        ActionMcp.layerHttp(
          Action.implement([Ready, Count], {
            ready: () => Effect.succeed({ ready: true }),
            count: ({ from }) => Effect.succeed(from + 1),
          }),
          { name: "shapes", version: "0" }
        )
      );

      const initialized = await web.handler(
        sessionRequest({
          method: "initialize",
          params: { ...initializeParams, protocolVersion },
        })
      );

      const session = initialized.headers.get("mcp-session-id") ?? "";

      const call = async (name: string, args: Schema.JsonObject) => {
        const response = await web.handler(
          sessionRequest({
            method: "tools/call",
            params: { name, arguments: args },
            session,
          })
        );

        return Schema.decodeUnknownSync(
          Schema.Record(Schema.String, Schema.Json)
        )(await response.json());
      };

      await expect(call("ready", {})).resolves.toMatchObject({
        result: { structuredContent: { ready: true }, isError: false },
      });

      const scalar = await call("count", { from: 41 });

      expect(scalar).toMatchObject({
        result: { content: [{ type: "text", text: "42" }] },
      });
      expect(scalar["result"]).not.toHaveProperty("structuredContent");
      expect(Object.keys(await call("count", { from: "x" }))).toContain(
        refusal
      );
    }
  );
});

const discover = async (web: ReturnType<typeof serve>) =>
  await web
    .handler(mcpRequest({ method: "server/discover" }))
    .then(async (response) => await response.json());

describe("2026-07-28 subscriptions", () => {
  const ping = Action.implement(
    Action.make("ping", {
      description: "Ping",
      readOnly: true,
      caller: Action.Anyone,
      input: {},
      success: Schema.Literal("pong"),
    }),
    () => Effect.succeed("pong" as const)
  );

  const readme = McpServer.resource({
    uri: "docs://readme",
    name: "README",
    content: Effect.succeed("#"),
  });

  it("are off on an endpoint of actions alone, whose tools never change", async () => {
    const web = serve(
      ActionMcp.layerHttp(ping, { name: "actions", version: "0" })
    );

    await expect(discover(web)).resolves.toMatchObject({
      result: { capabilities: { tools: { listChanged: false } } },
    });

    const listened = await web.handler(
      mcpRequest({
        method: "subscriptions/listen",
        params: { notifications: { toolsListChanged: true } },
      })
    );

    await expect(listened.text()).resolves.toContain('"error":{"code":-32601');
  });

  it("are on with features, whose resources may update, as Effect's default", async () => {
    const web = serve(
      ActionMcp.layerHttp(ping, {
        name: "features",
        version: "0",
        features: readme,
      })
    );

    await expect(discover(web)).resolves.toMatchObject({
      result: {
        capabilities: {
          tools: { listChanged: true },
          resources: { listChanged: true, subscribe: true },
        },
      },
    });
  });

  it("are on without features where allowSubscriptions is true", async () => {
    const web = serve(
      ActionMcp.layerHttp(ping, {
        name: "allowed",
        version: "0",
        allowSubscriptions: true,
      })
    );

    await expect(discover(web)).resolves.toMatchObject({
      result: { capabilities: { tools: { listChanged: true } } },
    });
  });
});

describe("a request-scoped MCP endpoint", () => {
  const Count = Action.make("count", {
    description: "Count",
    readOnly: true,
    caller: Action.Anyone,
    input: { from: Schema.Finite },
    success: Schema.Finite,
  });

  const counting = Action.implement(Count, ({ from }) =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;

      yield* server.notifications["notifications/progress"]({
        progressToken: "p",
        progress: 1,
      });

      return from + 1;
    })
  );

  const scoped = ActionMcp.layerHttp(counting, {
    name: "scoped",
    version: "0",
    requestScoped: true,
  });

  it("speaks MCP 2026-07-28 alone: no session, no subscription, and a DELETE answered 405", async () => {
    const web = serve(scoped);

    const discovered = await web.handler(
      mcpRequest({ method: "server/discover" })
    );

    await expect(discovered.json()).resolves.toMatchObject({
      result: {
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: { listChanged: false } },
      },
    });

    const initialized = await web.handler(
      sessionRequest({ method: "initialize", params: initializeParams })
    );

    expect(initialized.status).toBe(400);
    expect(initialized.headers.get("mcp-session-id")).toBeNull();
    await expect(initialized.json()).resolves.toMatchObject({
      error: {
        code: -32_020,
        message: "MCP-Protocol-Version header is required",
      },
    });

    const ended = await web.handler(endSession("any"));
    expect([ended.status, ended.headers.get("allow")]).toStrictEqual([
      405,
      "POST",
    ]);

    const listened = await web.handler(
      mcpRequest({
        method: "subscriptions/listen",
        params: { notifications: { toolsListChanged: true } },
      })
    );

    await expect(listened.text()).resolves.toContain('"error":{"code":-32601');
  });

  it("answers a call with the handler's progress notifications before its result", async () => {
    const web = serve(scoped);

    const called = await web.handler(
      mcpRequest({
        method: "tools/call",
        params: {
          name: "count",
          arguments: { from: 1 },
          _meta: { progressToken: "p" },
        },
      })
    );

    const text = await called.text();

    expect(called.status).toBe(200);
    expect(text.indexOf('"method":"notifications/progress"')).toBeGreaterThan(
      -1
    );
    expect(text.indexOf('"structuredContent":2')).toBeGreaterThan(
      text.indexOf('"method":"notifications/progress"')
    );
  });

  it.effect("is called by ActionMcp.client as a long-lived endpoint is", () =>
    Effect.gen(function* () {
      const mcp = yield* ActionMcp.client([Count]);

      expect(yield* mcp.count({ from: 41 })).toBe(42);
    }).pipe(Effect.provide(Testing.layer(scoped)))
  );
});

const listTools = async (handler: (request: Request) => Promise<Response>) => {
  const response = await handler(mcpRequest({ method: "tools/list" }));
  expect(response.status).toBe(200);

  const reply = Schema.decodeUnknownSync(
    Schema.Struct({
      result: Schema.Struct({ tools: Schema.Array(McpSchema.Tool) }),
    })
  )(await response.json());

  return reply.result.tools;
};

describe("descriptions", () => {
  it("describes each action in OpenAPI, to MCP, on a Toolkit and in CLI help by its contract's description", async () => {
    const Describe = Action.make("describe", {
      description: "What this action does, for every caller.",
      readOnly: true,
      caller: Action.Anyone,
    });

    const app = Action.implement(Describe, () => Effect.void);
    const { description } = Describe;

    const operation = OpenApi.fromApi(ActionHttp.make([Describe]).api).paths[
      "/api/describe"
    ]?.post;

    const [tool] = await listTools(makeTestMcp(app).handler);

    expect({
      http: operation?.description,
      mcp: tool?.description,
      toolkit: ActionToolkit.make(app).toolkit.tools.describe.description,
      cli: ActionCli.command(app, Describe).description,
    }).toStrictEqual({
      http: description,
      mcp: description,
      toolkit: description,
      cli: description,
    });
  });
});

const expectReferencesResolve = (document: Schema.Json) => {
  const refs: string[] = [];

  const visit = (value: Schema.Json | undefined) => {
    if (value === undefined) {
      return;
    }

    if (!Predicate.isObjectKeyword(value)) {
      return;
    }

    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && Predicate.isString(item)) {
        refs.push(item);
      } else {
        visit(item);
      }
    }
  };

  visit(document);
  expect(refs.length).toBeGreaterThan(0);

  for (const ref of refs) {
    expect(ref.startsWith("#/$defs/")).toBe(true);
    const path = JsonPointer.parseUriFragment(ref);

    if (path === undefined) {
      throw new Error(`Invalid JSON pointer: ${ref}`);
    }

    let target: unknown = document;

    for (const segment of path) {
      const object = Schema.decodeUnknownSync(
        Schema.Record(Schema.String, Schema.Unknown)
      )(target);

      expect(Object.hasOwn(object, segment)).toBe(true);
      target = object[segment];
    }

    expect(target).toBeDefined();
  }
};

const implementations = (
  inputs: Readonly<Record<string, Action.Any["input"] | undefined>>
) =>
  Object.entries(inputs).map(([name, input]) =>
    Action.implement(
      Action.make(name, {
        description: name,
        readOnly: true,
        caller: Action.Anyone,
        input,
      }),
      () => Effect.void
    )
  );

const statuses = (errors: ReadonlyArray<Schema.Codec<unknown, unknown>>) =>
  Object.keys(
    OpenApi.fromApi(
      ActionHttp.make([
        Action.make("fail", {
          description: "",
          readOnly: false,
          caller: Action.Anyone,
          error: errors,
        }),
      ]).api
    ).paths["/api/fail"]?.post?.responses ?? {}
  ).toSorted();

const listedFeatures = async (handler: Handler) => {
  const resources = await handler(mcpRequest({ method: "resources/list" }));
  const prompts = await handler(mcpRequest({ method: "prompts/list" }));

  const result = await listTools(handler);

  return {
    tools: result.map(({ name }) => name).toSorted(),
    resources: await resources.json(),
    prompts: await prompts.json(),
  };
};

describe("projection boundaries", () => {
  it("serves scalar input over HTTP", async () => {
    const Echo = Action.make("echo", {
      description: "HTTP scalar input",
      readOnly: false,
      caller: Action.Anyone,
      input: Schema.String,
      success: Schema.String,
    });

    const web = makeTestHttp(Action.implement(Echo, Effect.succeed), {
      prefix: "/rpc",
    });

    const response = await web.handler(post("/rpc/echo", "hello"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toBe("hello");
  });

  it.effect("sends a declared error without an HTTP status as 422", () =>
    Effect.gen(function* () {
      const Failure = Schema.TaggedStruct("Failure", {
        message: Schema.String,
      });

      const Fail = Action.make("fail", {
        description: "Declared failure",
        readOnly: false,
        caller: Action.Anyone,
        success: Schema.String,
        error: [Failure],
      });

      const apps = Action.implement([Fail], {
        fail: () => Effect.fail(Failure.make({ message: "Safe failure" })),
      });

      const Http = ActionHttp.make([Fail]);

      expect(
        OpenApi.fromApi(Http.api).paths["/api/fail"]?.post?.responses
      ).toHaveProperty("422");

      yield* Effect.gen(function* () {
        const response = yield* send(post("/api/fail"));
        expect(response.status).toBe(422);
        expect(yield* response.json).toStrictEqual(
          Failure.make({ message: "Safe failure" })
        );

        const client = yield* ActionHttp.client(Http);

        expect(yield* Effect.flip(client.fail())).toStrictEqual(
          Failure.make({ message: "Safe failure" })
        );
      }).pipe(
        Effect.provide(
          Testing.layer(ActionHttp.layer(ActionHttp.make([Fail]), apps))
        )
      );
    })
  );

  const Missing = Schema.TaggedStruct("Missing", {}).annotate({
    httpApiStatus: 404,
  });

  const Conflict = Schema.TaggedStruct("Conflict", {}).annotate({
    httpApiStatus: 409,
  });

  it.effect.each([
    ["listed", [Missing, Conflict]],
    ["in a union", [Schema.Union([Missing, Conflict])]],
    [
      "suspended, as a recursive error is written",
      [Schema.suspend(() => Missing), Schema.suspend(() => Conflict)],
    ],
    [
      "in a suspended union",
      [Schema.suspend(() => Schema.Union([Missing, Conflict]))],
    ],
    [
      "on the suspension, winning over what it suspends",
      [
        Schema.suspend(() => Schema.TaggedStruct("Missing", {})).annotate({
          httpApiStatus: 404,
        }),
        Schema.suspend(() =>
          Conflict.annotate({ httpApiStatus: 410 })
        ).annotate({
          httpApiStatus: 409,
        }),
      ],
    ],
  ] as const)("keeps each declared error's own HTTP status, %s", ([, errors]) =>
    Effect.gen(function* () {
      const Fail = Action.make("fail", {
        description: "Two failures",
        readOnly: false,
        caller: Action.Anyone,
        input: Schema.Struct({
          which: Schema.Literals(["missing", "conflict"]),
        }),
        success: Schema.String,
        error: errors,
      });

      const apps = Action.implement([Fail], {
        fail: ({ which }) =>
          which === "missing"
            ? Effect.fail(Missing.make({}))
            : Effect.fail(Conflict.make({})),
      });

      const Http = ActionHttp.make([Fail]);

      const responses = OpenApi.fromApi(Http.api).paths["/api/fail"]?.post
        ?.responses;

      expect(Object.keys(responses ?? {}).toSorted()).toStrictEqual([
        "200",
        "400",
        "401",
        "403",
        "404",
        "409",
        "503",
      ]);

      yield* Effect.gen(function* () {
        expect(
          (yield* send(post("/api/fail", { which: "missing" }))).status
        ).toBe(404);
        expect(
          (yield* send(post("/api/fail", { which: "conflict" }))).status
        ).toBe(409);

        const client = yield* ActionHttp.client(Http);

        expect(
          yield* Effect.flip(client.fail({ which: "conflict" }))
        ).toStrictEqual(Conflict.make({}));
      }).pipe(
        Effect.provide(
          Testing.layer(ActionHttp.layer(ActionHttp.make([Fail]), apps))
        )
      );
    })
  );

  it.effect(
    "reads a declared error's HTTP status past the checks after it, from a key annotation, and cleared by an explicit undefined, as Effect does",
    () =>
      Effect.gen(function* () {
        const nonEmpty = Schema.makeFilter(
          ({ id }: { readonly id: string }) => id.length > 0
        );

        const Lost = Schema.Struct({
          _tag: Schema.tag("Lost"),
          id: Schema.String,
        })
          .annotate({ httpApiStatus: 404 })
          .check(nonEmpty);

        class Gone extends Schema.TaggedError<
          Gone,
          { readonly brand: unique symbol }
        >()("Gone", { id: Schema.String }, { httpApiStatus: 410 }) {}

        const Moved = Schema.TaggedStruct("Moved", { id: Schema.String }).pipe(
          HttpApiSchema.status(409)
        );

        const Cleared = Schema.TaggedStruct("Cleared", { id: Schema.String })
          .pipe(HttpApiSchema.status(409))
          .annotate({ httpApiStatus: undefined });

        const Fail = Action.make("fail", {
          description: "Four failures",
          readOnly: false,
          caller: Action.Anyone,
          input: Schema.Struct({
            which: Schema.Literals(["lost", "gone", "moved", "cleared"]),
          }),
          success: Schema.String,
          error: [Lost, Gone, Moved, Cleared],
        });

        const failures = {
          lost: { _tag: "Lost", id: "a" },
          gone: new Gone({ id: "a" }),
          moved: Moved.make({ id: "a" }),
          cleared: Cleared.make({ id: "a" }),
        } as const;

        const apps = Action.implement([Fail], {
          fail: ({ which }) => Effect.fail(failures[which]),
        });

        const Http = ActionHttp.make([Fail]);

        expect(
          Object.keys(
            OpenApi.fromApi(Http.api).paths["/api/fail"]?.post?.responses ?? {}
          ).toSorted()
        ).toStrictEqual([
          "200",
          "400",
          "401",
          "403",
          "404",
          "409",
          "410",
          "422",
          "503",
        ]);

        yield* Effect.gen(function* () {
          const client = yield* ActionHttp.client(Http);

          for (const [which, status] of [
            ["lost", 404],
            ["gone", 410],
            ["moved", 409],
            ["cleared", 422],
          ] as const) {
            expect(
              (yield* send(post("/api/fail", { which }))).status,
              which
            ).toBe(status);
            expect(
              yield* Effect.flip(client.fail({ which })),
              which
            ).toStrictEqual(failures[which]);
          }
        }).pipe(Effect.provide(Testing.layer(ActionHttp.layer(Http, apps))));
      })
  );

  it("sends a union with a status of its own at that status, and a member without one as 422", () => {
    const Late = Schema.TaggedStruct("Late", {});

    expect(
      statuses([
        Schema.Union([Missing, Conflict]).annotate({ httpApiStatus: 410 }),
      ])
    ).toStrictEqual(["200", "400", "401", "403", "410", "503"]);
    expect(statuses([Schema.Union([Missing, Late])])).toStrictEqual([
      "200",
      "400",
      "401",
      "403",
      "404",
      "422",
      "503",
    ]);
  });

  it("carries each action's mcp hints to its MCP and native tools, MCP's defaults for the rest", async () => {
    const Lookup = Action.make("lookup", {
      description: "Look up",
      readOnly: true,
      caller: Action.Anyone,
      mcp: { idempotentHint: true, openWorldHint: false },
    });

    const Append = Action.make("append", {
      description: "Append",
      readOnly: false,
      caller: Action.Anyone,
      mcp: { destructiveHint: false },
    });

    const Wipe = Action.make("wipe", {
      description: "Wipe",
      readOnly: false,
      caller: Action.Anyone,
      mcp: { idempotentHint: true },
    });

    const Purge = Action.make("purge", {
      description: "A read stating destructive, as given",
      readOnly: true,
      caller: Action.Anyone,
      mcp: { destructiveHint: true },
    });

    const app = Action.implement([Lookup, Append, Wipe, Purge], {
      lookup: () => Effect.void,
      append: () => Effect.void,
      wipe: () => Effect.void,
      purge: () => Effect.void,
    });

    const annotations = {
      lookup: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      append: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      wipe: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      purge: {
        readOnlyHint: true,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    };

    const mcp = makeTestMcp(app);

    const listed = await listTools(mcp.handler);
    expect(
      Object.fromEntries(listed.map((tool) => [tool.name, tool.annotations]))
    ).toMatchObject(annotations);

    const { tools } = ActionToolkit.make(app).toolkit;
    expect(
      Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => [
          name,
          {
            readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
            destructiveHint: Context.get(tool.annotations, Tool.Destructive),
            idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
            openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
          },
        ])
      )
    ).toStrictEqual(annotations);
  });

  it("carries a title and `_meta` to its MCP and native tools, only where given", async () => {
    const meta = { "ui/resourceUri": "ui://lookup" };

    const Lookup = Action.make("lookup", {
      description: "Look up",
      readOnly: true,
      caller: Action.Anyone,
      mcp: { title: "Look up a record", _meta: meta },
    });

    const Plain = Action.make("plain", {
      description: "Plain",
      readOnly: true,
      caller: Action.Anyone,
    });

    const app = Action.implement([Lookup, Plain], {
      lookup: () => Effect.void,
      plain: () => Effect.void,
    });

    const listed = await listTools(makeTestMcp(app).handler);
    const lookup = listed.find(({ name }) => name === "lookup");
    const plain = listed.find(({ name }) => name === "plain");

    expect(lookup?.annotations?.title).toBe("Look up a record");
    expect(lookup?._meta).toStrictEqual(meta);
    expect(plain?.annotations).not.toHaveProperty("title");
    expect(plain?._meta).toBeUndefined();

    const { tools } = ActionToolkit.make(app).toolkit;
    expect(Context.getOrUndefined(tools.lookup.annotations, Tool.Title)).toBe(
      "Look up a record"
    );
    expect(
      Context.getOrUndefined(tools.lookup.annotations, Tool.Meta)
    ).toStrictEqual(meta);
  });

  it("declares each built-in error once on every tool and endpoint", () => {
    const Declared = Action.make("whoAmI", {
      description: "Name the authenticated principal",
      readOnly: true,
      caller: Action.Anyone,
      success: Schema.String,
    });

    const { tools } = ActionToolkit.make(
      Action.implement(Declared, () => Effect.succeed("ada"))
    ).toolkit;

    for (const error of [
      new Action.InvalidInput(),
      new Action.Unauthenticated(),
      new Action.Forbidden(),
      new Action.Unavailable(),
    ]) {
      const json = Schema.encodeSync(Schema.toCodecJson(Action.BuiltIn))(error);

      expect(Schema.decodeSync(tools.whoAmI.failureSchema)(json)).toStrictEqual(
        error
      );
    }

    const responses = OpenApi.fromApi(ActionHttp.make([Declared]).api).paths[
      "/api/whoAmI"
    ]?.post?.responses;

    expect(Object.keys(responses ?? {}).toSorted()).toStrictEqual([
      "200",
      "400",
      "401",
      "403",
      "503",
    ]);

    for (const [status, error] of [
      ["401", "UnauthenticatedEncoded"],
      ["403", "ForbiddenEncoded"],
      ["503", "UnavailableEncoded"],
    ] as const) {
      expect(
        responses?.[status]?.content?.["application/json"]?.schema
      ).toStrictEqual({
        $ref: `#/components/schemas/${error}`,
      });
    }
  });

  it("reports a declared error over MCP as its message, its encoding in _meta, and an error with no message as its JSON", async () => {
    class Denied extends Schema.TaggedError<
      Denied,
      { readonly brand: unique symbol }
    >()("Denied", {
      path: Schema.String,
      message: Schema.String,
    }) {}

    class Unlabelled extends Schema.TaggedError<
      Unlabelled,
      { readonly brand: unique symbol }
    >()("Unlabelled", { id: Schema.String }) {}

    const Fail = Action.make("fail", {
      description: "Error with a message",
      readOnly: false,
      caller: Action.Anyone,
      input: { which: Schema.Literals(["denied", "missing"]) },
      success: Schema.String,
      error: [Denied, Unlabelled],
    });

    const message = 'old_string not found in a.ts:\n\t"x"';

    const mcp = makeTestMcp(
      Action.implement([Fail], {
        fail: ({ which }) =>
          which === "denied"
            ? Effect.fail(new Denied({ path: "a.ts", message }))
            : Effect.fail(new Unlabelled({ id: "1" })),
      })
    );

    const denied = await mcp.handler(rawToolCall("fail", { which: "denied" }));

    await expect(denied.json()).resolves.toMatchObject({
      result: {
        isError: true,
        content: [{ type: "text", text: message }],
        _meta: {
          "io.github.gjermundgaraba.effect-actions/error": {
            _tag: "Denied",
            path: "a.ts",
            message,
          },
        },
      },
    });

    const missing = await mcp.handler(
      rawToolCall("fail", { which: "missing" })
    );

    await expect(missing.json()).resolves.toMatchObject({
      result: {
        isError: true,
        content: [{ type: "text", text: '{"_tag":"Unlabelled","id":"1"}' }],
        _meta: {
          "io.github.gjermundgaraba.effect-actions/error": {
            _tag: "Unlabelled",
            id: "1",
          },
        },
      },
    });
  });

  it.each(["Node", "acme/Node~x", "Node % 雪"])(
    "publishes recursive MCP input and output with resolvable references: %s",
    async (identifier) => {
      interface Node {
        readonly name: string;
        readonly children: readonly Node[];
      }

      const Node: Schema.Codec<Node> = Schema.Struct({
        name: Schema.String,
        children: Schema.Array(Schema.suspend(() => Node)),
      }).annotate({ identifier });

      const Tree = Action.make("tree", {
        description: "Recursive object",
        readOnly: false,
        caller: Action.Anyone,
        input: Node,
        success: Node,
      });

      const web = makeTestMcp(
        Action.implement([Tree], { tree: Effect.succeed })
      );

      const tools = await listTools(web.handler);
      expect(tools).toHaveLength(1);
      const [tool] = tools;

      if (tool === undefined) {
        throw new Error("Missing tree tool");
      }

      expect(tool.inputSchema.type).toBe("object");

      const definitions = Schema.decodeUnknownSync(
        Schema.Record(Schema.String, Schema.JsonObject)
      )(tool.inputSchema["$defs"]);

      expect(definitions[identifier]).toMatchObject({ type: "object" });
      expectReferencesResolve(
        Schema.decodeUnknownSync(Schema.Json)(tool.inputSchema)
      );
      expectReferencesResolve(
        Schema.decodeUnknownSync(Schema.Json)(tool.outputSchema)
      );

      const value = {
        name: "root",
        children: [{ name: "leaf", children: [] }],
      };

      const response = await web.handler(rawToolCall("tree", value));
      await expect(response.json()).resolves.toMatchObject({
        result: { isError: false, structuredContent: value },
      });
    }
  );

  const One = Schema.Struct({ kind: Schema.Literal("one"), id: Schema.String });

  it("serves input whose JSON Schema is one object, a suspended or declared one included", async () => {
    class Fields extends Schema.Class<
      Fields,
      { readonly brand: unique symbol }
    >("Fields")({
      id: Schema.String,
    }) {}

    const Declared = Schema.declare(
      Schema.is(Schema.Struct({ id: Schema.String })),
      {
        toCodecJson: Function.constUndefined,
      }
    ).check(
      Schema.makeFilter(() => true, {
        toJsonSchema: () => ({
          type: "object",
          properties: { id: { type: "string" } },
        }),
      })
    );

    const inputs = {
      none: undefined,
      struct: One,
      identified: One.annotate({ identifier: "One" }),
      optional: Schema.Struct({ id: Schema.optionalKey(One) }),
      record: Schema.Record(Schema.String, Schema.Finite),
      class: Fields,
      suspended: Schema.suspend(() => One),
      identifiedAlias: Schema.suspend(() =>
        One.annotate({ identifier: "Aliased" })
      ).annotate({ identifier: "Alias" }),
      declared: Declared,
    };

    const tools = await listTools(makeTestMcp(implementations(inputs)).handler);

    expect(
      tools.map(({ name, inputSchema }) => [name, inputSchema.type])
    ).toStrictEqual(Object.keys(inputs).map((name) => [name, "object"]));
  });

  it("refuses input that is not one object with keys, naming every such action", () => {
    class NoFields extends Schema.Class<
      NoFields,
      { readonly brand: unique symbol }
    >("NoFields")({}) {}

    const Other = Schema.Struct({
      kind: Schema.Literal("other"),
      code: Schema.Finite,
    });

    const inputs = {
      union: Schema.Union([One, Other]),
      nullable: Schema.NullOr(One),
      singleMemberUnion: Schema.Union([One]),
      scalar: Schema.String,
      identifiedScalar: Schema.String.annotate({ identifier: "Named" }),
      array: Schema.Array(One),
      tuple: Schema.Tuple([Schema.String]),
      emptyStruct: Schema.Struct({}),
      fieldless: NoFields,
    };

    const refused = implementations(inputs);

    const status = Action.implement(
      Action.make("status", {
        description: "Status",
        readOnly: true,
        caller: Action.Anyone,
      }),
      () => Effect.void
    );

    const options = { name: "test", version: "0" };
    const message = `MCP tool input must be one object with keys, such as a struct: ${Object.keys(inputs).join(", ")} (wrap a union, an array or a scalar in a field, omit input for no arguments, or leave the action out of actions)`;

    expect(() => ActionMcp.layerHttp([status, ...refused], options)).toThrow(
      message
    );
    expect(() => ActionMcp.runStdio(refused, options)).toThrow(message);
  });

  it("refuses a native feature's tool of an action's name", async () => {
    const Ping = Action.make("ping", {
      description: "Ping",
      readOnly: true,
      caller: Action.Anyone,
    });

    const Native = Toolkit.make(Tool.make("ping", { success: Schema.String }));

    const native = McpServer.toolkit(Native).pipe(
      Layer.provide(Native.toLayer({ ping: () => Effect.succeed("native") }))
    );

    const app = Action.implement(Ping, () => Effect.void);

    const served = serve(
      ActionMcp.layerHttp(app, { name: "test", version: "0", features: native })
    );

    await expect(listTools(served.handler)).rejects.toThrow(
      "Duplicate MCP tool: ping, claimed by an action and a native feature (rename the native tool, or leave the action out of actions)"
    );
  });

  it("serves native resources, prompts and tools given as features", async () => {
    const Ping = Action.make("ping", {
      description: "Ping",
      readOnly: true,
      caller: Action.Anyone,
    });

    const Native = Toolkit.make(
      Tool.make("native", { success: Schema.String })
    );

    const native = Layer.mergeAll(
      McpServer.resource({
        uri: "docs://readme",
        name: "README",
        content: Effect.succeed("#"),
      }),
      McpServer.prompt({
        name: "triage",
        content: () => Effect.succeed("Triage."),
      }),
      McpServer.toolkit(Native).pipe(
        Layer.provide(
          Native.toLayer({ native: () => Effect.succeed("native") })
        )
      )
    );

    const app = Action.implement(Ping, () => Effect.void);
    const options = { name: "test", version: "0" };

    const served = serve(
      ActionMcp.layerHttp(app, { ...options, features: native })
    );

    await expect(listedFeatures(served.handler)).resolves.toMatchObject({
      tools: ["native", "ping"],
      resources: {
        result: { resources: [{ uri: "docs://readme", name: "README" }] },
      },
      prompts: { result: { prompts: [{ name: "triage" }] } },
    });
  });

  it("fails to build a native feature merged beside an endpoint, naming McpServer", async () => {
    const app = Action.implement(
      Action.make("ping", {
        description: "Ping",
        readOnly: true,
        caller: Action.Anyone,
      }),
      () => Effect.void
    );

    const beside = Layer.merge(
      ActionMcp.layerHttp(app, { name: "test", version: "0" }),
      McpServer.prompt({
        name: "triage",
        content: () => Effect.succeed("Triage."),
      })
    );

    const built = Effect.scoped(
      Layer.build(beside.pipe(Layer.provide(HttpRouter.layer)))
    );

    // @ts-expect-error -- The failure under test: no McpServer is provided.
    const exit = await Effect.runPromiseExit(built);

    assert(Exit.isFailure(exit));
    expect(String(Cause.squash(exit.cause))).toContain(
      "Service not found: effect/ai/McpServer"
    );
  });

  it("gives a handler its own endpoint's registry beside another endpoint", async () => {
    const ListTools = Action.make("list-tools", {
      description: "This server's tools",
      readOnly: true,
      caller: Action.Anyone,
      success: Schema.Array(Schema.String),
    });

    const OnlyB = Action.make("only-b", {
      description: "Served on /b",
      readOnly: true,
      caller: Action.Anyone,
    });

    const web = serve(
      Layer.mergeAll(
        ActionMcp.layerHttp(
          Action.implement(ListTools, () =>
            Effect.map(McpServer.McpServer, ({ tools }) =>
              tools.map(({ tool }) => tool.name)
            )
          ),
          { name: "a", version: "0", path: "/a" }
        ),
        ActionMcp.layerHttp(
          Action.implement(OnlyB, () => Effect.void),
          { name: "b", version: "0", path: "/b" }
        )
      )
    );

    const called = await web.handler(
      mcpRequest({
        method: "tools/call",
        params: { name: "list-tools", arguments: {} },
        path: "/a",
      })
    );

    await expect(valueOf(called)).resolves.toStrictEqual(["list-tools"]);
  });

  it.effect(
    "reads features with the services provided around the endpoints, built once for all",
    () =>
      Effect.gen(function* () {
        class Docs extends Context.Service<Docs, string>()(
          "registration/Docs"
        ) {}

        let built = 0;

        const docs = Layer.effect(
          Docs,
          Effect.sync(() => {
            built += 1;

            return "# Acme";
          })
        );

        const features = Layer.unwrap(
          Effect.map(Effect.service(Docs), (readme) =>
            Layer.mergeAll(
              McpServer.resource({
                uri: "docs://readme",
                name: "README",
                content: Effect.succeed(readme),
              }),
              McpServer.prompt({
                name: "triage",
                content: () => Effect.succeed(`Triage with ${readme}`),
              })
            )
          )
        );

        const app = Action.implement(
          Action.make("ping", {
            description: "Ping",
            readOnly: true,
            caller: Action.Anyone,
          }),
          () => Effect.void
        );

        const endpoints = Layer.mergeAll(
          ActionMcp.layerHttp(app, {
            name: "a",
            version: "0",
            path: "/a",
            features,
          }),
          ActionMcp.layerHttp(app, {
            name: "b",
            version: "0",
            path: "/b",
            features,
          })
        ).pipe(Layer.provide(docs));

        yield* Effect.gen(function* () {
          for (const url of ["/a", "/b"]) {
            const read = yield* HttpClient.execute(
              ActionMcp.request(
                "resources/read",
                { uri: "docs://readme" },
                { url }
              )
            );

            expect(yield* read.json).toMatchObject({
              result: { contents: [{ uri: "docs://readme", text: "# Acme" }] },
            });

            const got = yield* HttpClient.execute(
              ActionMcp.request("prompts/get", { name: "triage" }, { url })
            );

            expect(yield* got.json).toMatchObject({
              result: {
                messages: [
                  { content: { type: "text", text: "Triage with # Acme" } },
                ],
              },
            });
          }
        }).pipe(Effect.provide(Testing.layer(endpoints)));

        expect(built).toBe(1);
      })
  );

  it("serves scalar declared errors on both transports; MCP shows them as text", async () => {
    const Scalar = Action.make("scalar", {
      description: "Scalar error",
      readOnly: false,
      caller: Action.Anyone,
      success: Schema.String,
      error: [Schema.String],
    });

    const apps = Action.implement([Scalar], {
      scalar: () => Effect.fail("failure"),
    });

    const web = makeTestHttp(apps);

    const mcp = makeTestMcp(apps);

    const response = await web.handler(post("/api/scalar"));
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toBe("failure");

    const scalarResponse = await mcp.handler(rawToolCall("scalar"));

    await expect(scalarResponse.json()).resolves.toMatchObject({
      result: {
        isError: true,
        content: [{ type: "text", text: "failure" }],
        _meta: { "io.github.gjermundgaraba.effect-actions/error": "failure" },
      },
    });
  });

  it("answers an undeclared AiError, as a model call leaks one, as any undeclared failure over HTTP and MCP", async () => {
    const Leaked = Action.make("leaked", {
      description: "Undeclared failure",
      readOnly: false,
      caller: Action.Anyone,
      success: Schema.String,
    });

    const leakedFromAModel = AiError.make({
      module: "LanguageModel",
      method: "generateText",
      reason: new AiError.UnknownError({ description: "secret prompt" }),
    });

    // @ts-expect-error -- The failure under test: an AiError the action does not declare.
    const apps = Action.implement(Leaked, () => Effect.fail(leakedFromAModel));

    const http = await makeTestHttp(apps).handler(post("/api/leaked"));
    expect(http.status).toBe(500);
    await expect(http.text()).resolves.toBe("");

    const leakedResponse = await makeTestMcp(apps).handler(
      rawToolCall("leaked")
    );

    const reply = await leakedResponse.text();

    expect(reply).toContain('"isError":true');
    expect(reply).toContain("internal server error");
    expect(reply).not.toContain("secret");
  });

  it("answers an action without success with an empty 200 over HTTP: no body, no content type", async () => {
    const Touch = Action.make("touch", {
      description: "Returns nothing",
      readOnly: false,
      caller: Action.Anyone,
    });

    const web = makeTestHttp(Action.implement(Touch, () => Effect.void));
    const response = await web.handler(post("/api/touch"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBeNull();
    await expect(response.text()).resolves.toBe("");
  });

  it("lowers declaration schemas to JSON identically on both transports", async () => {
    const Stamp = Action.make("stamp", {
      description: "Date round trip",
      readOnly: false,
      caller: Action.Anyone,
      input: Schema.Struct({ d: Schema.Date }),
      success: Schema.Struct({ d: Schema.Date }),
    });

    const apps = Action.implement([Stamp], { stamp: Effect.succeed });
    const iso = "1970-01-01T00:00:00.000Z";
    const web = makeTestHttp(apps);

    const mcp = makeTestMcp(apps);

    const tools = await listTools(mcp.handler);
    expect(tools[0]?.inputSchema.properties).toStrictEqual({
      d: { type: "string" },
    });
    const http = await web.handler(post("/api/stamp", { d: iso }));
    expect(http.status).toBe(200);
    await expect(http.json()).resolves.toStrictEqual({ d: iso });

    const stampResponse = await mcp.handler(rawToolCall("stamp", { d: iso }));

    await expect(stampResponse.json()).resolves.toMatchObject({
      result: { isError: false, structuredContent: { d: iso } },
    });
  });

  it.effect.each(["HTTP", "MCP"] as const)(
    "passes %s cancellation to the running Effect and finalizes it",
    (transport) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<undefined>();
        const stopped = yield* Deferred.make<undefined>();

        const Slow = Action.make("slow", {
          description: "Wait",
          readOnly: false,
          caller: Action.Anyone,
          success: Schema.String,
        });

        const apps = Action.implement([Slow], {
          slow: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(Deferred.succeed(stopped, undefined))
            ),
        });

        const routes =
          transport === "HTTP"
            ? ActionHttp.layer(ActionHttp.make([Slow]), apps)
            : ActionMcp.layerHttp(apps, { name: "test", version: "0" });

        yield* Effect.gen(function* () {
          const running = yield* Effect.forkChild(
            send(transport === "HTTP" ? post("/api/slow") : rawToolCall("slow"))
          );

          yield* Deferred.await(started);
          yield* Fiber.interrupt(running);
          yield* Deferred.await(stopped);
        }).pipe(Effect.provide(Testing.layer(routes)));
      })
  );
});

const same = () =>
  Action.make("same", {
    description: "",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

describe("MCP registration", () => {
  const WhoAmI = Action.make("whoAmI", {
    description: "Current user",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const Invoice = Action.make("invoice", {
    description: "Invoice total",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const Audit = Action.make("audit", {
    description: "Audit",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const whoAmI = Action.implement(WhoAmI, () => Effect.succeed("ada"));

  const billing = Action.implement([Invoice, Audit], {
    invoice: () => Effect.succeed("4"),
    audit: () => Effect.succeed("clean"),
  });

  it("serves several implementations as the tools of one endpoint", async () => {
    const web = makeTestMcp([whoAmI, billing]);

    const tools = await listTools(web.handler);

    expect(tools.map(({ name }) => name).toSorted()).toStrictEqual([
      "audit",
      "invoice",
      "whoAmI",
    ]);

    const whoAmIResponse = await web.handler(rawToolCall("whoAmI"));

    await expect(whoAmIResponse.json()).resolves.toMatchObject({
      result: { content: [{ type: "text", text: "ada" }] },
    });
  });

  it("names each tool after its action, and checks names where tools are served", () => {
    const First = same();
    const Second = same();

    expect(() => ActionHttp.make([First, Second])).toThrow(
      "Duplicate action or event: same"
    );

    const apps = [
      Action.implement(First, () => Effect.succeed("a")),
      Action.implement(Second, () => Effect.succeed("b")),
    ];

    const options = { name: "test", version: "0" };
    const shared = "same (pass one implementation of it, or rename one)";

    expect(() => ActionMcp.layerHttp(apps, options)).toThrow(
      `Duplicate MCP tool: ${shared}`
    );
    expect(() => ActionMcp.runStdio(apps, options)).toThrow(
      `Duplicate MCP tool: ${shared}`
    );
    expect(() => ActionToolkit.make(apps)).toThrow(`Duplicate tool: ${shared}`);

    const Other = Action.make("other", {
      description: "",
      readOnly: false,
      caller: Action.Anyone,
      success: Schema.String,
    });

    expect(() =>
      ActionMcp.layerHttp(
        [whoAmI, Action.implement(Other, () => Effect.succeed("b"))],
        options
      )
    ).not.toThrow();
  });
});
