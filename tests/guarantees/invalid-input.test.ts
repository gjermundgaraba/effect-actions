import { describe, expect, it } from "@effect/vitest";
import type { Exit } from "effect";
import {
  Arbitrary,
  Context,
  Effect,
  Layer,
  Predicate,
  Redacted,
  Schema,
  SchemaTransformation,
  Stream,
  Struct,
} from "effect";
import { McpSchema } from "effect/ai";
import {
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiClient, HttpApiSchema, OpenApi } from "effect/http-api";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { causeOf, exec, printed } from "../support/cli-services.js";
import { Posted } from "../support/events.js";
import {
  mcpRequest,
  post,
  rawToolCall,
  send,
  sendRawNdjson,
  valueOrSquashedCause,
} from "../support/requests.js";
import { serve } from "../support/serve.js";

class Rejected extends Schema.TaggedError<
  Rejected,
  { readonly brand: unique symbol }
>()("Rejected", { error: Schema.String }, { httpApiStatus: 409 }) {}

const Echo = Action.make("echo", {
  description: "Echo",
  readOnly: false,
  caller: Action.Anyone,
  input: { value: Schema.Finite },
  success: Schema.Finite,
  error: [Rejected],
});

const Http = ActionHttp.make([Echo]);

const invalidInputMessage = async (response: Response) =>
  Schema.decodeUnknownSync(Action.InvalidInput)(await response.json()).message;

const issuesOf = (failure: Action.BuiltIn) =>
  Predicate.isTagged(failure, "InvalidInput") ? failure.issues : undefined;

const countedEcho = () => {
  const calls = { count: 0 };

  const app = Action.implement(Echo, ({ value }) =>
    Effect.sync(() => {
      calls.count += 1;

      return value;
    })
  );

  return { app, calls };
};

const save = (body: Schema.Json) => send(post("/api/save", body));

describe("a request's content type", () => {
  it("answers 415 to every body a page may send without a preflight, so a cross-site write never runs", async () => {
    class Session extends Context.Service<Session, string>()(
      "invalid-input/Session"
    ) {}

    const crossSiteSessionCookie = HttpRouter.middleware<{
      provides: Session;
    }>()((route) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        request.cookies["session"] === "s3cr3t"
          ? Effect.provideService(route, Session, "alice")
          : Effect.succeed(HttpServerResponse.empty({ status: 401 }))
      )
    );

    const { app, calls } = countedEcho();

    const web = serve(
      Layer.mergeAll(
        ActionHttp.layer(Http, app).pipe(
          Layer.provide(crossSiteSessionCookie.layer)
        ),
        HttpRouter.cors({
          allowedOrigins: ["https://app.example.com"],
          credentials: true,
        })
      )
    );

    const body = JSON.stringify({ value: 1 });

    const from = (
      origin: string,
      headers: Record<string, string> = {},
      sent: Blob | string = body
    ) =>
      new Request("http://localhost/api/echo", {
        method: "POST",
        headers: { origin, cookie: "session=s3cr3t", ...headers },
        body: sent,
      });

    const untyped = from("https://evil.example.com", {}, new Blob([body]));
    expect(untyped.headers.get("content-type")).toBeNull();

    const untypedResponse = await web.handler(untyped);

    expect(untypedResponse.status).toBe(415);

    for (const type of [
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=x",
    ]) {
      const simpleResponse = await web.handler(
        from("https://evil.example.com", { "content-type": type })
      );

      expect(simpleResponse.status).toBe(415);
    }

    expect(calls.count).toBe(0);

    for (const type of [
      "application/json",
      "application/json; charset=utf-8",
    ]) {
      const typed = from("https://app.example.com", { "content-type": type });

      const typedResponse = await web.handler(typed);

      expect(typedResponse.status).toBe(200);
    }

    expect(calls.count).toBe(2);
  });

  it.effect(
    "serves an input annotated with another encoding as JSON, to the binding's client too",
    () =>
      Effect.gen(function* () {
        const noPreflightEncodings = [
          HttpApiSchema.asFormUrlEncoded(),
          HttpApiSchema.asJson({ contentType: "text/plain" }),
        ];

        for (const encoding of noPreflightEncodings) {
          const Rename = Action.make("rename", {
            description: "Rename",
            readOnly: false,
            caller: Action.Anyone,
            input: Schema.Struct({ name: Schema.String }).pipe(encoding),
            success: Schema.String,
          });

          const Renaming = ActionHttp.make([Rename]);

          const app = Action.implement(Rename, ({ name }) =>
            Effect.succeed(name)
          );

          yield* Effect.gen(function* () {
            for (const [type, body] of [
              ["application/x-www-form-urlencoded", "name=Ada"],
              ["text/plain", '{"name":"Ada"}'],
            ] as const) {
              const refused = yield* send(
                new Request("http://localhost/api/rename", {
                  method: "POST",
                  headers: { "content-type": type },
                  body,
                })
              );

              expect(refused.status).toBe(415);
            }

            const client = yield* ActionHttp.client(Renaming);

            expect(yield* client.rename({ name: "Ada" })).toBe("Ada");
          }).pipe(
            Effect.provide(Testing.layer(ActionHttp.layer(Renaming, app)))
          );
        }
      })
  );

  it("names the content type a 415 refuses, or none", async () => {
    const web = serve(ActionHttp.layer(Http, countedEcho().app));

    const sendWithHeaders = async (headers: Record<string, string>) => {
      const response = await web.handler(
        new Request("http://localhost/api/echo", {
          method: "POST",
          headers,
          body: new Blob([JSON.stringify({ value: 1 })]),
        })
      );

      return [response.status, await response.text()];
    };

    await expect(sendWithHeaders({})).resolves.toStrictEqual([
      415,
      "Unsupported content-type: none",
    ]);
    await expect(
      sendWithHeaders({ "content-type": "text/plain" })
    ).resolves.toStrictEqual([415, "Unsupported content-type: text/plain"]);
  });
});

const decodeMcp = Schema.decodeUnknownSync(
  Schema.Struct({ result: McpSchema.CallToolResult })
);

describe("undeclared fields", () => {
  it.effect(
    "refuses undeclared input fields on the server, nested ones too; every typed client drops them",
    () =>
      Effect.gen(function* () {
        const seen: unknown[] = [];

        const Save = Action.make("save", {
          description: "Save",
          readOnly: false,
          caller: Action.Anyone,
          input: {
            value: Schema.Finite,
            owner: Schema.Struct({ id: Schema.String }),
          },
          success: Schema.Finite,
        });

        const SaveHttp = ActionHttp.make([Save]);
        const SaveRpc = ActionRpc.make([Save]);

        const app = Action.implement(Save, (input) =>
          Effect.sync(() => seen.push(input))
        );

        const input = OpenApi.fromApi(SaveHttp.api).paths["/api/save"]?.post
          ?.requestBody?.content["application/json"]?.schema;

        expect(input).toMatchObject({
          additionalProperties: false,
          properties: { owner: { additionalProperties: false } },
        });

        yield* Effect.gen(function* () {
          const refusal = HttpClientResponse.schemaBodyJson(
            Action.InvalidInput
          );

          const extra = yield* save({
            value: 1,
            owner: { id: "a" },
            admin: true,
          });

          expect(extra.status).toBe(400);
          expect((yield* refusal(extra)).message).toContain('at ["admin"]');

          const nested = yield* save({
            value: 1,
            owner: { id: "a", role: "admin" },
          });

          expect(nested.status).toBe(400);
          expect((yield* refusal(nested)).message).toContain(
            'at ["owner"]["role"]'
          );

          expect(seen).toStrictEqual([]);

          const wider = {
            value: 1,
            owner: { id: "a", role: "admin" },
            admin: true,
          };

          yield* (yield* ActionHttp.client(SaveHttp)).save(wider);
          yield* (yield* HttpApiClient.make(SaveHttp.api)).save({
            payload: wider,
          });
          yield* (yield* ActionMcp.client([Save])).save(wider);
          yield* Effect.flatMap(ActionRpc.client(SaveRpc), (client) =>
            client.save(wider)
          ).pipe(
            Effect.provide(
              RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
                Layer.provide(RpcSerialization.layerJson)
              )
            )
          );
        }).pipe(
          Effect.provide(
            Testing.layer(
              Layer.mergeAll(
                ActionHttp.layer(SaveHttp, app),
                ActionMcp.layerHttp(app, { name: "test", version: "0" }),
                ActionRpc.layer(SaveRpc, app).pipe(
                  Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
                  Layer.provide(RpcSerialization.layerJson)
                )
              )
            )
          )
        );

        expect(seen).toStrictEqual(
          Array.from({ length: 4 }, () => ({ value: 1, owner: { id: "a" } }))
        );
      })
  );

  it("refuses undeclared fields in the input only: a wider success is encoded to its fields", async () => {
    const Profile = Action.make("profile", {
      description: "A profile, from a record holding more",
      readOnly: true,
      caller: Action.Anyone,
      success: { id: Schema.String },
    });

    const stored = { id: "a", passwordHash: "secret" };

    const web = serve(
      ActionHttp.layer(
        ActionHttp.make([Profile]),
        Action.implement(Profile, () => Effect.succeed(stored))
      )
    );

    const response = await web.handler(post("/api/profile"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ id: "a" });
  });
});

describe("InvalidInput", () => {
  it("answers a body that is not JSON with InvalidInput, naming none of it", async () => {
    const { app, calls } = countedEcho();
    const web = serve(ActionHttp.layer(Http, app));

    const invalidJson = await web.handler(
      new Request("http://localhost/api/echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{secret",
      })
    );

    expect(invalidJson.status).toBe(400);
    await expect(invalidInputMessage(invalidJson)).resolves.not.toContain(
      "secret"
    );
    expect(calls.count).toBe(0);
  });

  it("answers InvalidInput on every binding and every layer of one router", async () => {
    const Other = Action.make("other", {
      description: "Other",
      readOnly: true,
      caller: Action.Anyone,
      input: { value: Schema.Finite },
      success: Schema.Finite,
    });

    const both = ActionHttp.make([Echo, Other]);
    const second = ActionHttp.make([Other], { prefix: "/second" });
    const other = Action.implement(Other, ({ value }) => Effect.succeed(value));

    const web = serve(
      Layer.mergeAll(
        ActionHttp.layer(
          both,
          Action.implement(Echo, ({ value }) => Effect.succeed(value))
        ),
        ActionHttp.layer(both, other),
        ActionHttp.layer(second, other)
      )
    );

    for (const path of ["/api/echo", "/api/other", "/second/other"]) {
      const response = await web.handler(post(path, { value: "not a number" }));

      expect(response.status).toBe(400);
      await expect(invalidInputMessage(response)).resolves.toContain(
        'at ["value"]'
      );
    }
  });

  it("answers a handler's own InvalidInput as declared", async () => {
    const app = Action.implement(Echo, ({ value }) =>
      value > 10
        ? Effect.fail(new Action.InvalidInput({ message: "Too large" }))
        : Effect.succeed(value)
    );

    const web = serve(ActionHttp.layer(Http, app));

    const http = await web.handler(post("/api/echo", { value: 11 }));
    expect(http.status).toBe(400);
    await expect(invalidInputMessage(http)).resolves.toBe("Too large");
  });

  it.effect(
    "names each issue of input that does not decode by its path, on every InvalidInput",
    () =>
      Effect.gen(function* () {
        const Order = Action.make("order", {
          description: "Order",
          readOnly: false,
          caller: Action.Anyone,
          input: {
            kind: Schema.Literal("order"),
            lines: Schema.Array(
              Schema.Struct({ sku: Schema.String, count: Schema.Finite })
            ),
          },
          success: Schema.String,
        });

        const app = Action.implement(Order, ({ lines }) =>
          lines.length === 0
            ? Effect.fail(
                new Action.InvalidInput({
                  message: "An order needs a line",
                  issues: [{ path: ["lines"], message: "Expected a line" }],
                })
              )
            : Effect.succeed("ordered")
        );

        const OrderHttp = ActionHttp.make([Order]);

        const answered = (input: Parameters<typeof post>[1]) =>
          Effect.flatMap(
            send(post("/api/order", input)),
            (response) => response.json
          ).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Action.InvalidInput)),
            Effect.provide(Testing.layer(ActionHttp.layer(OrderHttp, app)))
          );

        const nested = {
          kind: "order",
          lines: [
            { sku: "a", count: 1 },
            { sku: "b", count: "two" },
          ],
        };

        const http = yield* answered({ ...nested, note: "extra" });

        expect(http.issues).toHaveLength(2);
        expect(http.issues.map(({ path }) => path)).toContainEqual([
          "lines",
          1,
          "count",
        ]);
        expect(http.issues.map(({ path }) => path)).toContainEqual(["note"]);
        expect(http.message).toContain('at ["lines"][1]["count"]');

        const wrongTopLevelLiteral = yield* answered({
          kind: "refund",
          lines: [{ sku: "a", count: 1 }],
        });

        expect(wrongTopLevelLiteral.issues).toHaveLength(1);

        const own = yield* answered({ kind: "order", lines: [] });

        expect(own.issues).toStrictEqual([
          { path: ["lines"], message: "Expected a line" },
        ]);

        expect(
          (yield* Schema.encodeEffect(Action.InvalidInput)(
            new Action.InvalidInput()
          )).issues
        ).toStrictEqual([]);

        const client = yield* Action.client(app);

        const inProcess = yield* Effect.flip(
          client.order({
            kind: "order",
            lines: [{ sku: "a", count: Number.NaN }],
          })
        );

        expect(issuesOf(inProcess)?.map(({ path }) => path)).toStrictEqual([
          ["lines", 0, "count"],
        ]);

        const { stderr } = yield* printed(
          exec(ActionCli.command(app, Order), [
            "--kind",
            "order",
            "--lines",
            '[{"sku":"a"}]',
          ])
        );

        expect(stderr.join("\n")).toContain('"path":["lines",0,"count"]');

        const document = OpenApi.fromApi(OrderHttp.api);

        expect(
          document.paths["/api/order"]?.post?.responses["400"]
        ).toMatchObject({
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/InvalidInputEncoded" },
            },
          },
        });
        expect(
          document.components.schemas["InvalidInputEncoded"]
        ).toMatchObject({
          properties: {
            issues: { type: "array", items: { required: ["path", "message"] } },
          },
          required: ["_tag", "message", "issues"],
        });
      })
  );

  it.effect(
    "answers a schema failure of one's own as the surfaces answer input",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          Schema.decodeUnknownEffect(
            Schema.Struct({ tenant: Schema.String, page: Schema.Finite })
          )({
            tenant: "secret-tenant",
            page: "two",
          }).pipe(Effect.mapError(Action.InvalidInput.fromSchemaError))
        );

        expect(refused).toBeInstanceOf(Action.InvalidInput);
        expect(refused.issues).toMatchObject([{ path: ["page"] }]);
        expect(refused.issues[0]?.message).toContain("number");
        expect(refused.message).toContain('at ["page"]');
        expect(JSON.stringify(refused)).not.toContain("two");
      })
  );

  it.effect(
    "names a symbol key of an issue's path as its string form, which JSON can carry",
    () =>
      Effect.gen(function* () {
        const secret = Symbol("secret");

        const failure = yield* Effect.flip(
          Schema.decodeUnknownEffect(
            Schema.Struct({ [secret]: Schema.String })
          )({
            [secret]: 1,
          })
        );

        expect(
          Action.InvalidInput.fromSchemaError(failure).issues.map(
            ({ path }) => path
          )
        ).toStrictEqual([["Symbol(secret)"]]);
      })
  );

  it.effect(
    "says where input does not decode and what it expects, never a value sent, on every surface",
    () =>
      Effect.gen(function* () {
        const Login = Action.make("login", {
          description: "Log in",
          readOnly: false,
          caller: Action.Anyone,
          input: {
            password: Schema.Redacted(
              Schema.String.check(Schema.isMinLength(12))
            ),
            pin: Schema.String.check(Schema.isPattern(/^\d{4}$/u)),
            count: Schema.Finite,
          },
          success: Schema.String,
        });

        let calls = 0;

        const app = Action.implement(Login, () =>
          Effect.sync(() => {
            calls += 1;

            return "in";
          })
        );

        const sent = {
          password: "hunter2",
          pin: "pin-secret",
          count: "count-secret",
        };

        const wider = { ...sent, note: "note-secret" };

        const routes = Layer.merge(
          ActionHttp.layer(ActionHttp.make([Login]), app),
          ActionMcp.layerHttp(app, { name: "test", version: "0" })
        );

        const answered = (request: Request) =>
          Effect.flatMap(send(request), (response) => response.text).pipe(
            Effect.provide(Testing.layer(routes))
          );

        const http = yield* answered(post("/api/login", wider));
        const mcp = yield* answered(rawToolCall("login", wider));

        const tools = ActionToolkit.make(app);

        const [called] = yield* Effect.flatMap(tools.toolkit, (toolkit) =>
          Effect.flatMap(toolkit.handle("login", wider), Stream.runCollect)
        ).pipe(Effect.provide(tools.layer));

        const { stderr } = yield* printed(
          exec(ActionCli.command(app, Login), [
            "--password",
            sent.password,
            "--pin",
            sent.pin,
            "--count",
            sent.count,
          ])
        );

        const client = yield* Action.client(app);

        const inProcess = yield* Effect.flip(
          client.login({
            password: Redacted.make(sent.password),
            pin: sent.pin,
            count: Number.NaN,
          })
        );

        const answers = [
          http,
          mcp,
          JSON.stringify(called?.encodedResult),
          stderr.join("\n"),
        ];

        for (const answer of answers) {
          expect(answer).toContain(
            'Expected a value with a length of at least 12\\n  at [\\"password\\"]'
          );

          for (const value of Object.values(wider)) {
            expect(answer).not.toContain(value);
          }
        }

        for (const answer of [http, mcp, stderr.join("\n")]) {
          expect(answer).toContain('at [\\"pin\\"]');
          expect(answer).toContain('at [\\"count\\"]');
        }

        for (const answer of [http, mcp]) {
          expect(answer).toContain('at [\\"note\\"]');
        }

        expect(inProcess).toBeInstanceOf(Action.InvalidInput);

        for (const path of ['at ["password"]', 'at ["pin"]', 'at ["count"]']) {
          expect(inProcess.message).toContain(path);
        }

        for (const value of [sent.password, sent.pin]) {
          expect(inProcess.message).not.toContain(value);
          expect(JSON.stringify(issuesOf(inProcess))).not.toContain(value);
        }

        expect(calls).toBe(0);
      })
  );
});

describe("a typed client's input that does not encode", () => {
  const sending = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("sent"))
  );

  const overRpc = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
    Layer.provide(RpcSerialization.layerNdjson)
  );

  const Watched = ActionRpc.make([Echo, Posted]);

  const clients: ReadonlyArray<{
    readonly client: string;
    readonly refused: Effect.Effect<
      Exit.Exit<unknown, unknown>,
      never,
      HttpClient.HttpClient
    >;
  }> = [
    {
      client: "ActionHttp.client's call",
      refused: Effect.exit(
        Effect.flatMap(ActionHttp.client(Http), (client) =>
          // @ts-expect-error -- A caller outside TypeScript passes what it holds.
          client.echo({ value: "1" })
        )
      ),
    },
    {
      client: "ActionHttp.client's watch",
      refused: Effect.exit(
        Effect.gen(function* () {
          const client = yield* ActionHttp.client(ActionHttp.make([Posted]));

          return yield* Stream.runDrain(
            // @ts-expect-error -- A channel is a string.
            client.watch(Posted, { channel: 1 })
          );
        })
      ),
    },
    {
      client: "ActionRpc.client's call",
      refused: Effect.exit(
        Effect.flatMap(ActionRpc.client(Watched), (client) =>
          // @ts-expect-error -- A caller outside TypeScript passes what it holds.
          client.echo({ value: "1" })
        ).pipe(Effect.scoped, Effect.provide(overRpc))
      ),
    },
    {
      client: "ActionRpc.client's watch",
      refused: Effect.exit(
        Effect.flatMap(ActionRpc.client(Watched), (client) =>
          // @ts-expect-error -- A channel is a string.
          Stream.runDrain(client.watch(Posted, { channel: 1 }))
        ).pipe(Effect.scoped, Effect.provide(overRpc))
      ),
    },
    {
      client: "ActionMcp.client's call",
      refused: Effect.exit(
        Effect.flatMap(ActionMcp.client([Echo]), (client) =>
          // @ts-expect-error -- A caller outside TypeScript passes what it holds.
          client.echo({ value: "1" })
        )
      ),
    },
    {
      client: "ActionMcp.client's watch",
      refused: Effect.exit(
        Effect.gen(function* () {
          const client = yield* ActionMcp.client([Posted]);

          return yield* Stream.runDrain(
            // @ts-expect-error -- A channel is a string.
            client.watch(Posted, { channel: 1 })
          );
        })
      ),
    },
  ];

  it.effect.each(clients)(
    "fails with InvalidInput, sending nothing, over $client",
    ({ refused }) =>
      Effect.gen(function* () {
        const failure = valueOrSquashedCause(yield* refused);

        expect(failure).toBeInstanceOf(Action.InvalidInput);
        expect(failure).toMatchObject({
          issues: [{ path: [expect.any(String)] }],
        });
      }).pipe(Effect.provide(sending))
  );
});

describe("an input or success transformation", () => {
  it("executes each input/output transformation once per call", async () => {
    let decodes = 0;
    let encodes = 0;

    const number = Schema.String.pipe(
      Schema.decodeTo(
        Schema.Finite,
        SchemaTransformation.transform({
          decode: (value) => {
            decodes += 1;

            return Number(value);
          },
          encode: (value) => {
            encodes += 1;

            return String(value);
          },
        })
      )
    );

    const Counted = Action.make("echo", {
      description: "Count codec operations",
      readOnly: false,
      caller: Action.Anyone,
      input: { value: number },
      success: number,
    });

    const app = Action.implement(Counted, ({ value }) => Effect.succeed(value));

    const web = serve(
      Layer.merge(
        ActionHttp.layer(ActionHttp.make([Counted]), app),
        ActionMcp.layerHttp(app, { name: "test", version: "0" })
      )
    );

    const overHttp = await web.handler(post("/api/echo", { value: "7" }));

    await expect(overHttp.json()).resolves.toBe("7");

    const overMcp = await web.handler(rawToolCall("echo", { value: "7" }));

    const mcp = decodeMcp(await overMcp.json());

    expect(mcp.result.content).toStrictEqual([{ type: "text", text: "7" }]);
    expect(decodes).toBe(2);
    expect(encodes).toBe(2);
  });
});

describe("an empty input or success", () => {
  const Empty = Action.make("empty", {
    description: "No input",
    readOnly: true,
    caller: Action.Anyone,
  });

  const app = Action.implement(Empty, () => Effect.void);

  it("has the input of one whose input is {}", () => {
    const Braces = Action.make("empty", {
      description: "No input",
      readOnly: true,
      caller: Action.Anyone,
      input: {},
    });

    expect(Braces.input).toBe(Empty.input);
  });

  const web = () => {
    const server = serve(
      Layer.merge(
        ActionHttp.layer(ActionHttp.make([Empty]), app),
        ActionMcp.layerHttp(app, { name: "test", version: "0" })
      )
    );

    return server;
  };

  it("takes only {} over HTTP, and a body", async () => {
    const { handler } = web();

    const call = async (init: RequestInit) =>
      await handler(
        new Request("http://localhost/api/empty", { method: "POST", ...init })
      );

    const json = { "content-type": "application/json" };

    const empty = await call({ headers: json, body: "{}" });

    expect(empty.status).toBe(200);

    const withField = await call({ headers: json, body: '{"x":1}' });

    expect(withField.status).toBe(400);
    const missing = await call({ headers: json });
    expect(missing.status).toBe(400);
    await expect(invalidInputMessage(missing)).resolves.not.toBe("");
  });

  it("is a closed object tool over MCP", async () => {
    const { handler } = web();

    const response = await handler(mcpRequest({ method: "tools/list" }));

    const listed = await response.json();

    expect(listed).toMatchObject({
      result: {
        tools: [
          { inputSchema: { type: "object", additionalProperties: false } },
        ],
      },
    });

    const emptyResponse = await handler(rawToolCall("empty", { x: 1 }));

    const extra = decodeMcp(await emptyResponse.json());

    expect(extra.result.isError).toBe(true);
  });

  it("publishes `success: {}` as the closed empty object", async () => {
    const EmptySuccess = Action.make("empty", {
      description: "Empty",
      readOnly: true,
      caller: Action.Anyone,
      success: {},
    });

    const { handler } = serve(
      ActionMcp.layerHttp(
        Action.implement(EmptySuccess, () => Effect.succeed({})),
        { name: "test", version: "0" }
      )
    );

    const response = await handler(mcpRequest({ method: "tools/list" }));

    const listed = await response.json();

    expect(listed).toMatchObject({
      result: {
        tools: [
          {
            outputSchema: { type: "object", additionalProperties: false },
          },
        ],
      },
    });
  });
});

describe("input with several fields that do not decode", () => {
  const Short = Schema.String.check(Schema.isMaxLength(8));

  const Fields = Action.make("fields", {
    description: "Take three short fields.",
    readOnly: true,
    caller: Action.Anyone,
    input: { a: Short, b: Short, c: Short },
  });

  const names = Struct.keys(Fields.input.fields);

  const app = Action.implement(Fields, () => Effect.void);

  const routes = Layer.mergeAll(
    ActionHttp.layer(ActionHttp.make([Fields]), app),
    ActionMcp.layerHttp(app, { name: "test", version: "0" }),
    ActionRpc.layer(ActionRpc.make([Fields]), app).pipe(
      Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
      Layer.provide(RpcSerialization.layerNdjson)
    )
  );

  const invalidInput = Schema.decodeUnknownSync(Action.InvalidInput);

  const invalidInputs = Arbitrary.all([
    Arbitrary.schema(Fields.input),
    Arbitrary.schema(Schema.Literals([...names, "none"])),
  ]).pipe(
    Arbitrary.map(([input, valid]) => {
      const broken = names.filter((name) => name !== valid);

      return {
        broken,
        input: {
          ...input,
          ...Object.fromEntries(broken.map((name) => [name, "x".repeat(9)])),
        },
      };
    })
  );

  it.effect.prop(
    "names every field that does not decode by its path, over HTTP, RPC, MCP, a command and in process",
    [invalidInputs],
    ([{ broken, input }]) =>
      Effect.gen(function* () {
        const expected = broken.map((name) => [name]);

        const http = yield* Effect.flatMap(
          send(post("/api/fields", input)),
          (response) => response.json
        );

        const { exits } = yield* sendRawNdjson([
          { tag: "fields", payload: input },
        ]);

        const [rpc] = exits.map(valueOrSquashedCause);

        const mcp = yield* Effect.flatMap(
          send(rawToolCall("fields", input)),
          (response) => response.text
        );

        const { exit } = yield* printed(
          exec(
            ActionCli.command(app, Fields),
            names.map((name) => `--${name}=${input[name]}`)
          )
        );

        const inProcess = yield* Effect.flip(
          (yield* Action.client(app)).fields(input)
        );

        for (const [surface, failure] of Object.entries({
          http,
          rpc,
          inProcess,
          cli: causeOf(exit),
        })) {
          const paths = invalidInput(failure).issues.map(({ path }) => path);

          expect(paths, surface).toHaveLength(expected.length);
          expect(paths, surface).toStrictEqual(
            expect.arrayContaining(expected)
          );
        }

        for (const name of names) {
          expect(mcp.includes(`at [\\"${name}\\"]`), `mcp ${name}`).toBe(
            broken.includes(name)
          );
        }
      }).pipe(Effect.provide(Testing.layer(routes))),
    { arbitrary: { runs: 50 } }
  );
});

describe("a subscription whose input and cursor do not decode", () => {
  const Tailed = Event.make("log.tailed", {
    description: "A line of one log.",
    input: { log: Schema.String },
    payload: { line: Schema.String },
    caller: Action.Anyone,
  });

  const tails = Event.implement(Tailed, {
    check: () => Effect.succeed({ cursor: "0", events: [] }),
  });

  const routes = Layer.mergeAll(
    ActionHttp.layer(ActionHttp.make([Tailed]), tails),
    ActionRpc.layer(ActionRpc.make([Tailed]), tails).pipe(
      Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
      Layer.provide(RpcSerialization.layerNdjson)
    )
  ).pipe(Layer.provide(Event.layerMemory));

  const invalidInput = Schema.decodeUnknownSync(Action.InvalidInput);

  it.effect(
    "names both by their path in the subscription, over HTTP and RPC",
    () =>
      Effect.gen(function* () {
        const subscription = { input: { log: 7 }, cursor: 7 };

        const http = yield* Effect.flatMap(
          send(post("/api/events/log.tailed", subscription)),
          (response) => response.json
        );

        const { exits } = yield* sendRawNdjson([
          { tag: "log.tailed", payload: subscription },
        ]);

        const [rpc] = exits.map(valueOrSquashedCause);

        for (const [surface, failure] of Object.entries({ http, rpc })) {
          const paths = invalidInput(failure).issues.map(({ path }) => path);

          expect(paths, surface).toHaveLength(2);
          expect(paths, surface).toStrictEqual(
            expect.arrayContaining([["input", "log"], ["cursor"]])
          );
        }
      }).pipe(Effect.provide(Testing.layer(routes)))
  );
});
