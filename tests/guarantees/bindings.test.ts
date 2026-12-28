import { NodeHttpServer } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Schema, Stream, Tracer } from "effect";
import { Toolkit } from "effect/ai";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { OpenApi } from "effect/http-api";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { authenticate } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import { withMcpClient } from "../support/mcp-client.js";
import {
  as,
  mcpRequest,
  post,
  rawToolCall,
  send,
  withBearer,
} from "../support/requests.js";
import { serve, serveWithContext } from "../support/serve.js";
import { recordSpans } from "../support/tracing.js";

class Actor extends Context.Service<Actor, string>()("bindings/Actor") {}

const identity = Action.make("identity", {
  description: "Request identity",
  readOnly: false,
  caller: Action.Anyone,
  success: Schema.String,
});

class Greeting extends Context.Service<Greeting, string>()(
  "bindings/Greeting"
) {}

describe("an implementation's build", () => {
  it("builds an implementation once per layer graph, however many surfaces serve it, and again in another runtime", async () => {
    let acquired = 0;
    let finalized = 0;

    const app = Action.implement(
      identity,
      Effect.gen(function* () {
        const greeting = yield* Effect.acquireRelease(
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              acquired += 1;
            });

            return yield* Greeting;
          }),
          () =>
            Effect.sync(() => {
              finalized += 1;
            })
        );

        return () => Effect.map(Actor, (actor) => `${greeting}/${actor}`);
      })
    );

    const routes = Layer.mergeAll(
      ActionHttp.layer(ActionHttp.make([identity]), app),
      ActionHttp.layer(ActionHttp.make([identity], { prefix: "/v2" }), app),
      ActionMcp.layerHttp(app, {
        name: "test",
        version: "0",
      })
    ).pipe(Layer.provide(Layer.succeed(Greeting, "build")));

    for (let runtime = 1; runtime <= 2; runtime += 1) {
      const web = serveWithContext(routes);

      try {
        const response = await web.handler(
          post("/api/identity"),
          Context.make(Actor, "http")
        );

        await expect(response.json()).resolves.toBe("build/http");

        const identityResponse = await web.handler(
          post("/v2/identity"),
          Context.make(Actor, "v2")
        );

        await expect(identityResponse.json()).resolves.toBe("build/v2");

        await withMcpClient(
          {
            fetch: async (request) =>
              await web.handler(request, Context.make(Actor, "mcp")),
          },
          async (client) => {
            const identityResult = await client.callTool({
              name: "identity",
              arguments: {},
            });

            expect(identityResult.content).toStrictEqual([
              { type: "text", text: "build/mcp" },
            ]);
          }
        );

        expect(acquired).toBe(runtime);
        expect(finalized).toBe(runtime - 1);
      } finally {
        await web.dispose();
      }

      expect(finalized).toBe(runtime);
    }
  });
});

const signedIn = (path: string) => send(withBearer(post(path), "alice"));

describe("selecting an implementation's actions", () => {
  const secret = Action.make("secret", {
    description: "Only for the signed in",
    readOnly: true,
    caller: CurrentActor,
    success: Schema.String,
  });

  const Http = ActionHttp.make([identity, secret], { authentication: Login });

  const counted = <RA = never, EAX = never, RAX = never>(
    authorize:
      | Action.Authorize<typeof secret, RA>
      | Effect.Effect<Action.Authorize<typeof secret, RA>, EAX, RAX>
  ) => {
    const runs = { built: 0 };

    const app = Action.implement(
      [identity, secret],
      Effect.sync(() => {
        runs.built += 1;

        return {
          identity: () => Effect.succeed("shared"),
          secret: () => Effect.succeed("hidden"),
        };
      }),
      { authorize }
    );

    return { runs, app };
  };

  const call = (path: string, name: "identity" | "secret") =>
    Effect.flatMap(
      ActionMcp.client([identity, secret], { ...as("alice"), url: path }),
      (mcp) =>
        mcp[name]().pipe(
          Effect.catchTag("Forbidden", ({ _tag }) => Effect.succeed(_tag))
        )
    );

  it.effect(
    "serves only the listed actions as tools, from the builder's one run",
    () =>
      Effect.gen(function* () {
        const { runs, app } = counted(() => Effect.void);

        const Count = Action.make("count", {
          description: "Counts",
          readOnly: true,
          caller: Action.Anyone,
          input: Schema.Finite,
          success: Schema.Finite,
        });

        const counter = Action.implement(Count, (n) => Effect.succeed(n));

        const routes = Layer.mergeAll(
          ActionHttp.layer(Http, app).pipe(Layer.provide(authenticate)),
          ActionMcp.layerHttp([app, counter], {
            name: "tools",
            version: "0",
            contracts: [identity],
          })
        );

        yield* Effect.gen(function* () {
          const listed = yield* (yield* send(
            mcpRequest({ method: "tools/list" })
          )).json;

          expect(listed).toMatchObject({
            result: { tools: [{ name: "identity" }] },
          });
          expect(yield* call("/mcp", "identity")).toBe("shared");
          expect(yield* (yield* signedIn("/api/secret")).json).toBe("hidden");
        }).pipe(Effect.provide(Testing.layer(routes)));

        expect(runs.built).toBe(1);

        const { toolkit } = ActionToolkit.make(app, { contracts: [identity] });

        expect(Object.keys(toolkit.tools)).toStrictEqual(["identity"]);

        const result = yield* Effect.flatMap(toolkit, (tools) =>
          Effect.flatMap(tools.handle("identity", {}), Stream.runCollect)
        ).pipe(Effect.provide(ActionToolkit.make(app).layer));

        expect(result).toMatchObject([{ isFailure: false, result: "shared" }]);
      })
  );
});

describe("a builder beside HttpRouter.serve", () => {
  const Count = Action.make("count", {
    description: "",
    readOnly: true,
    caller: Action.Anyone,
    success: Schema.Finite,
  });

  const Http = ActionHttp.make([Count]);

  const counted = () => {
    const builds = { count: 0 };

    const app = Action.implement(
      Count,
      Effect.sync(() => {
        builds.count += 1;
        let calls = 0;

        return () =>
          Effect.sync(() => {
            calls += 1;

            return calls;
          });
      })
    );

    return { app, builds };
  };

  it.effect.each(["routes first", "job first"] as const)(
    "builds once for a job inside the served layer, which shares the routes' state (%s)",
    (order) =>
      Effect.gen(function* () {
        const { app, builds } = counted();
        const tools = ActionToolkit.make(app);

        const job = Layer.effectDiscard(
          Effect.flatMap(tools.toolkit, (toolkit) =>
            Effect.flatMap(toolkit.handle("count", {}), Stream.runDrain)
          )
        ).pipe(Layer.provide(tools.layer));

        const routes = ActionHttp.layer(Http, app);

        const server = HttpRouter.serve(
          order === "routes first"
            ? Layer.mergeAll(routes, job)
            : Layer.mergeAll(job, routes),
          { disableLogger: true, disableListenLog: true }
        ).pipe(Layer.provideMerge(NodeHttpServer.layerTest));

        const count = yield* Effect.flatMap(ActionHttp.client(Http), (client) =>
          client.count()
        ).pipe(Effect.provide(server));

        expect([builds.count, count]).toStrictEqual([1, 2]);
      })
  );
});

const recorded = async <A>(call: (tracer: Tracer.Tracer) => Promise<A>) => {
  const { spans, tracer } = recordSpans();

  await call(tracer);

  return spans.flatMap((span) => [...span.attributes.values()]);
};

describe("serving a binding", () => {
  it("keeps same-contract implementations apart over MCP", async () => {
    const a = Action.implement(identity, () => Effect.succeed("a"));
    const b = Action.implement(identity, () => Effect.succeed("b"));

    const web = serve(
      Layer.mergeAll(
        ActionMcp.layerHttp(a, {
          name: "a",
          version: "0",
          path: "/a",
        }),
        ActionMcp.layerHttp(b, {
          name: "b",
          version: "0",
          path: "/b",
        })
      )
    );

    for (const name of ["a", "b", "a"]) {
      await withMcpClient(
        { fetch: web.handler, path: `/${name}` },
        async (client) => {
          const identityResult = await client.callTool({
            name: "identity",
            arguments: {},
          });

          expect(identityResult.content).toStrictEqual([
            { type: "text", text: name },
          ]);
        }
      );
    }
  });
});

describe("a call's spans", () => {
  it("keeps a tool call's arguments off its spans over MCP, as HTTP keeps its body, where Effect's toolkit records them when asked, a Schema.Redacted value included", async () => {
    const SignIn = Action.make("login", {
      description: "",
      readOnly: false,
      caller: Action.Anyone,
      input: { password: Schema.Redacted(Schema.String) },
      success: Schema.String,
    });

    const app = Action.implement(SignIn, () => Effect.succeed("in"));

    const web = serveWithContext(
      Layer.mergeAll(
        ActionHttp.layer(ActionHttp.make([SignIn]), app),
        ActionMcp.layerHttp(app, { name: "test", version: "0" })
      )
    );

    const tools = ActionToolkit.make(app);
    const sent = { password: "hunter2" };

    const http = await recorded(
      async (tracer) =>
        await web.handler(
          post("/api/login", sent),
          Context.make(Tracer.Tracer, tracer)
        )
    );

    const mcp = await recorded(
      async (tracer) =>
        await web.handler(
          rawToolCall("login", sent),
          Context.make(Tracer.Tracer, tracer)
        )
    );

    const toolkit = await recorded(async (tracer) => {
      await Effect.flatMap(tools.toolkit, (handled) =>
        Effect.flatMap(handled.handle("login", sent), Stream.runDrain)
      ).pipe(
        Effect.withSpan("caller"),
        Effect.provide(tools.layer),
        Effect.provideService(Toolkit.RecordToolArguments, true),
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.runPromise
      );
    });

    expect(http).toContain("login");
    expect(mcp).toContain("login");
    expect(JSON.stringify(http)).not.toContain("hunter2");
    expect(JSON.stringify(mcp)).not.toContain("hunter2");
    expect(toolkit).toContain(JSON.stringify(sent));
  });
});

class Tenant extends Context.Service<Tenant, string>()("bindings/Tenant") {}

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
  input: { amount: Schema.FiniteFromString },
  success: Schema.Finite,
});

const Audit = Action.make("audit", {
  description: "Audit",
  readOnly: false,
  caller: Action.Anyone,
  success: Schema.String,
});

const whoAmI = Action.implement(
  WhoAmI,
  Effect.map(Tenant, (tenant) => () => Effect.succeed(`ada@${tenant}`))
);

const billing = Action.implement([Invoice, Audit], {
  invoice: ({ amount }) => Effect.succeed(amount * 2),
  audit: () => Effect.succeed("clean"),
});

const Http = ActionHttp.make([WhoAmI, Invoice, Audit]);

describe("a binding's errors", () => {
  it("refuses at serving a binding spread with another descriptor than its protected event type names, on each binding", () => {
    class Stranger extends Context.Service<Stranger, { readonly id: string }>()(
      "bindings/Stranger"
    ) {
      static principal(stranger: typeof Stranger.Service) {
        return stranger.id;
      }
    }

    const Changed = Event.make("user.changed", {
      description: "",
      payload: {},
      caller: CurrentActor,
    });

    const Elsewhere = Authentication.make("bindings.Elsewhere", Stranger);

    const changes = Event.implement(
      Changed,
      { check: () => Effect.succeed({ cursor: "0", events: [] }) },
      { authorize: Action.allowAll }
    );

    const refusal =
      "Protected event 'user.changed' requires its matching authentication descriptor";

    expect(() =>
      ActionHttp.layer(
        {
          ...ActionHttp.make([Changed], { authentication: Login }),
          authentication: Elsewhere,
        },
        changes
      )
    ).toThrow(refusal);
    expect(() =>
      ActionRpc.layer(
        {
          ...ActionRpc.make([Changed], { authentication: Login }),
          authentication: Elsewhere,
        },
        changes
      )
    ).toThrow(refusal);
  });

  it("declares an error schema reached twice once, a built-in in a union included", () => {
    const Gone = Schema.TaggedStruct("Gone", {});

    const Fetch = Action.make("fetch", {
      description: "",
      readOnly: true,
      caller: Action.Anyone,
      error: [Schema.Union([Action.Forbidden, Gone]), Gone],
    });

    const responses = OpenApi.fromApi(ActionHttp.make([Fetch]).api).paths[
      "/api/fetch"
    ]?.post?.responses;

    expect(
      responses?.["403"]?.content?.["application/json"]?.schema
    ).toStrictEqual({
      $ref: "#/components/schemas/ForbiddenEncoded",
    });
    expect(JSON.stringify(responses?.["422"]).match(/Gone/gu)).toHaveLength(1);
  });
});

const statuses = async (handler: (request: Request) => Promise<Response>) => {
  const whoAmIResponse = await handler(post("/api/whoAmI"));
  const invoiceResponse = await handler(post("/api/invoice", { amount: "2" }));

  return [whoAmIResponse.status, invoiceResponse.status];
};

describe("HTTP bindings", () => {
  it.each([
    { prefix: undefined, mounted: "/api", route: "/api/whoAmI" },
    { prefix: "/", mounted: "/", route: "/whoAmI" },
    { prefix: "/v1/", mounted: "/v1", route: "/v1/whoAmI" },
    {
      prefix: "/v1/internal",
      mounted: "/v1/internal",
      route: "/v1/internal/whoAmI",
    },
  ] as const)(
    "mounts routes and the document under prefix $prefix",
    async (mount) => {
      const binding = ActionHttp.make(
        [WhoAmI],
        mount.prefix === undefined ? {} : { prefix: mount.prefix }
      );

      const { handler } = serve(
        ActionHttp.layer(binding, whoAmI).pipe(
          Layer.provide(Layer.succeed(Tenant, "acme"))
        )
      );

      expect(binding.prefix).toBe(mount.mounted);

      const response = await handler(post(mount.route));

      await expect(response.json()).resolves.toBe("ada@acme");
      expect(Object.keys(OpenApi.fromApi(binding.api).paths)).toStrictEqual([
        mount.route,
      ]);
    }
  );

  const Alpha = Action.make("alpha", {
    description: "Alpha",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

  const Beta = Action.make("beta", {
    description: "Beta",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

  it("serves one implementation through bindings of its own, each routing what it holds", async () => {
    let built = 0;

    const app = Action.implement(
      [Alpha, Beta, Audit],
      Effect.sync(() => {
        built += 1;

        return {
          alpha: () => Effect.succeed("alpha"),
          beta: () => Effect.succeed("beta"),
          audit: () => Effect.succeed("audit"),
        };
      })
    );

    const Reads = ActionHttp.make([Alpha, Audit], { prefix: "/reads" });
    const Writes = ActionHttp.make([Beta], { prefix: "/writes" });

    const { handler } = serve(
      Layer.mergeAll(
        ActionHttp.layer(Reads, app),
        ActionHttp.layer(Writes, app)
      )
    );

    const answers = await Promise.all(
      [
        "/reads/alpha",
        "/reads/audit",
        "/writes/beta",
        "/reads/beta",
        "/writes/alpha",
      ].map(async (path) => {
        const response = await handler(post(path));

        return response.status === 200
          ? await response.json()
          : response.status;
      })
    );

    expect(answers).toStrictEqual(["alpha", "audit", "beta", 404, 404]);
    expect(built).toBe(1);
  });

  it("scopes router middleware to the layer it is provided to", async () => {
    const blocked = HttpRouter.middleware((route) =>
      Effect.as(route, HttpServerResponse.text("blocked", { status: 403 }))
    ).layer;

    const users = ActionHttp.layer(Http, whoAmI).pipe(
      Layer.provide(Layer.succeed(Tenant, "acme"))
    );

    const invoices = ActionHttp.layer(Http, billing);

    await expect(
      statuses(
        serve(Layer.mergeAll(users.pipe(Layer.provide(blocked)), invoices))
          .handler
      )
    ).resolves.toStrictEqual([403, 200]);
    await expect(
      statuses(
        serve(Layer.mergeAll(users, invoices.pipe(Layer.provide(blocked))))
          .handler
      )
    ).resolves.toStrictEqual([200, 403]);
    await expect(
      statuses(
        serve(Layer.mergeAll(users, invoices).pipe(Layer.provide(blocked)))
          .handler
      )
    ).resolves.toStrictEqual([403, 403]);
  });
});

const requirements = (document: OpenApi.OpenAPISpec) =>
  Object.fromEntries(
    Object.entries(document.paths).map(([path, item]) => [
      path,
      item.post?.security,
    ])
  );

describe("security from the contracts", () => {
  const Rename = Action.make("rename", {
    description: "Rename the caller",
    readOnly: false,
    caller: CurrentActor,
    input: { name: Schema.String },
    success: Schema.String,
  });

  const Secured = ActionHttp.make([WhoAmI, Rename], { authentication: Login });

  it("states the bearer scheme on every protected endpoint, and none on a public one", () => {
    expect(
      OpenApi.fromApi(Secured.api).components.securitySchemes
    ).toStrictEqual({
      "example.Login.bearer": { type: "http", scheme: "Bearer" },
    });
    expect(requirements(OpenApi.fromApi(Secured.api))).toStrictEqual({
      "/api/whoAmI": [],
      "/api/rename": [{ "example.Login.bearer": [] }],
    });

    const open = ActionHttp.make([WhoAmI, Invoice]);

    expect(OpenApi.fromApi(open.api).components.securitySchemes).toStrictEqual(
      {}
    );
    expect(requirements(OpenApi.fromApi(open.api))).toStrictEqual({
      "/api/whoAmI": [],
      "/api/invoice": [],
    });
  });
});
