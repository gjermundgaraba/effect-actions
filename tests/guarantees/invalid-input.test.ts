import { describe, expect, it } from "@effect/vitest";
import {
  Arbitrary,
  Context,
  Effect,
  Layer,
  Predicate,
  Redacted,
  Schema,
  Stream,
  Struct,
} from "effect";
import {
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
import {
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
});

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

describe("an empty input or success", () => {
  const Empty = Action.make("empty", {
    description: "No input",
    readOnly: true,
    caller: Action.Anyone,
  });

  const app = Action.implement(Empty, () => Effect.void);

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
