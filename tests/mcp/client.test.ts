import { describe, expect, it } from "@effect/vitest";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import { layer as host } from "../support/app/app.js";
import { CurrentActor } from "../support/app/authorization.js";
import {
  Double,
  GetUser,
  RenameUser,
  Status,
  UserNotFound,
  WhoAmI,
} from "../support/app/contracts.js";
import { as } from "../support/requests.js";
import { serve } from "../support/serve.js";

const againstHost = <A, E>(
  program: Effect.Effect<A, E, HttpClient.HttpClient>
) => program.pipe(Effect.provide(Testing.layer(host)));

const mcpAs = (token = "alice") =>
  ActionMcp.client([GetUser, RenameUser, Double, WhoAmI], as(token));

const rawAnswer = (method: string, params: ActionMcp.Params) =>
  Effect.flatMap(HttpClient.HttpClient, (http) =>
    http.execute(ActionMcp.request(method, params))
  ).pipe(Effect.flatMap((response) => response.json));

describe("decodeResult", () => {
  const errorKey = "io.github.gjermundgaraba.effect-actions/error";
  const missing = { _tag: "UserNotFound", id: "404" };

  const failed = {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(missing) }],
    structuredContent: { id: "1", name: "Ada" },
  };

  it.effect("decodes only failures declared by the action or built in", () =>
    Effect.gen(function* () {
      const result = { ...failed, _meta: { [errorKey]: missing } };

      expect(
        yield* Effect.flip(ActionMcp.decodeResult(GetUser, result))
      ).toStrictEqual(new UserNotFound({ id: "404" }));
      expect(
        yield* Effect.flip(ActionMcp.decodeResult(Status, result))
      ).toMatchObject({
        _tag: "McpCallError",
        target: "status",
        reason: { _tag: "UndeclaredError" },
      });

      const unavailable = { _tag: "Unavailable", message: "Busy" };

      expect(
        yield* Effect.flip(
          ActionMcp.decodeResult(Status, {
            ...failed,
            _meta: { [errorKey]: unavailable },
          })
        )
      ).toStrictEqual(new Action.Unavailable({ message: "Busy" }));
    })
  );
});

describe("client", () => {
  it.effect(
    "encodes the input and decodes the success from the structured content",
    () =>
      Effect.gen(function* () {
        const results = yield* againstHost(
          Effect.gen(function* () {
            const mcp = yield* mcpAs();

            return [
              yield* mcp.getUser({ id: "1" }),
              yield* mcp.double({ value: 21 }),
              yield* mcp.whoAmI(),
            ];
          })
        );

        expect(results).toStrictEqual([
          { id: "1", name: "Ada" },
          42,
          { id: "alice", tenantId: "acme" },
        ]);
      })
  );

  const instant = DateTime.makeUnsafe("2026-11-23T12:00:00.000Z");
  const source = 'const a = "x";\n\tindented\n';

  it.effect.each([
    [
      "a string, quotes, tabs and newlines included",
      Schema.String,
      source,
      source,
    ],
    ["a string literal", Schema.Literal("on"), "on", "on"],
    [
      "an identified string",
      Schema.String.annotate({ identifier: "Source" }),
      source,
      source,
    ],
    [
      "a transformation encoding to a string",
      Schema.DateTimeUtc,
      instant,
      "2026-11-23T12:00:00.000Z",
    ],
  ] as const)(
    "sends %s as its raw text alone, and decodes it back",
    ([, success, value, text]) =>
      Effect.gen(function* () {
        const Read = Action.make("read", {
          description: "Reads",
          readOnly: true,
          caller: Action.Anyone,
          success,
        });

        const routes = ActionMcp.layerHttp(
          Action.implement(Read, () => Effect.succeed(value)),
          { name: "test", version: "0" }
        );

        const [decoded, sent, listed] = yield* Effect.all([
          Effect.flatMap(ActionMcp.client([Read]), (mcp) => mcp.read()),
          rawAnswer("tools/call", { name: "read", arguments: {} }),
          rawAnswer("tools/list", {}),
        ]).pipe(Effect.provide(Testing.layer(routes)));

        expect(decoded).toStrictEqual(value);
        expect(
          yield* ActionMcp.decodeResult(Read, {
            content: [{ type: "text", text }],
          })
        ).toStrictEqual(value);
        expect(sent).toMatchObject({
          result: { isError: false, content: [{ type: "text", text }] },
        });
        expect(sent).not.toHaveProperty("result.structuredContent");
        expect(listed).not.toHaveProperty("result.tools.0.outputSchema");
      })
  );

  it.effect(
    "sends a union holding a string as any other success, its string JSON beside its structured content, and decodes it back",
    () =>
      Effect.gen(function* () {
        const Read = Action.make("read", {
          description: "Reads",
          readOnly: true,
          caller: Action.Anyone,
          success: Schema.NullOr(Schema.String),
        });

        const routes = ActionMcp.layerHttp(
          Action.implement(Read, () => Effect.succeed(source)),
          { name: "test", version: "0" }
        );

        const [decoded, sent] = yield* Effect.all([
          Effect.flatMap(ActionMcp.client([Read]), (mcp) => mcp.read()),
          Effect.flatMap(HttpClient.HttpClient, (http) =>
            http.execute(
              ActionMcp.request("tools/call", { name: "read", arguments: {} })
            )
          ).pipe(Effect.flatMap((response) => response.json)),
        ]).pipe(Effect.provide(Testing.layer(routes)));

        expect(decoded).toBe(source);
        expect(sent).toMatchObject({
          result: {
            isError: false,
            structuredContent: source,
            content: [{ type: "text", text: JSON.stringify(source) }],
          },
        });
      })
  );

  it.effect(
    "fails with a declared error or a refusal as its decoded value",
    () =>
      Effect.gen(function* () {
        const results = yield* againstHost(
          Effect.gen(function* () {
            const alice = yield* mcpAs();
            const reader = yield* mcpAs("reader");
            const nobody = yield* mcpAs("nobody");

            return yield* Effect.all([
              Effect.flip(alice.getUser({ id: "404" })),
              Effect.flip(reader.renameUser({ id: "1", name: "Grace" })),
              Effect.flip(nobody.getUser({ id: "1" })),
            ]);
          })
        );

        expect(results).toStrictEqual([
          new UserNotFound({ id: "404" }),
          new Action.Forbidden({
            message: "Requires users:write.",
            scopes: ["users:write"],
          }),
          new Action.Unauthenticated({ message: "Unknown demo token." }),
        ]);
      })
  );

  it.effect(
    "fails with what its transform fails with, as it is, sending nothing, and authorizes a call with what the transform requires",
    () =>
      Effect.gen(function* () {
        class SignInRequired extends Schema.TaggedError<
          SignInRequired,
          { readonly brand: unique symbol }
        >()("SignInRequired", {
          message: Schema.String,
        }) {}

        class SignIn extends Context.Service<
          SignIn,
          { readonly token: Option.Option<string> }
        >()("mcp-client/SignIn") {}

        const sent: Array<string | null> = [];
        const web = serve(host);

        const recording = Testing.layer(async (request) => {
          sent.push(request.headers.get("authorization"));

          return await web.handler(request);
        });

        const mcp = yield* ActionMcp.client([WhoAmI], {
          transformClient: (client) =>
            HttpClient.mapRequestEffect(client, (request) =>
              Effect.flatMap(SignIn, ({ token }) =>
                Option.match(token, {
                  onNone: () =>
                    Effect.fail(
                      new SignInRequired({ message: "Run `acme login`" })
                    ),
                  onSome: (bearer) =>
                    Effect.succeed(
                      HttpClientRequest.bearerToken(request, bearer)
                    ),
                })
              )
            ),
        }).pipe(Effect.provide(recording));

        const signedOut = yield* Effect.flip(mcp.whoAmI()).pipe(
          Effect.provideService(SignIn, { token: Option.none() })
        );

        expect(signedOut).toStrictEqual(
          new SignInRequired({ message: "Run `acme login`" })
        );
        expect(sent).toStrictEqual([]);

        const caller = yield* mcp
          .whoAmI()
          .pipe(Effect.provideService(SignIn, { token: Option.some("alice") }));

        expect(caller).toStrictEqual({ id: "alice", tenantId: "acme" });
        expect(sent).toStrictEqual(["Bearer alice"]);
      })
  );

  it.effect("decodes a declared error of any shape, a string included", () =>
    Effect.gen(function* () {
      const Fail = Action.make("fail", {
        description: "Fails with a string",
        readOnly: false,
        caller: Action.Anyone,
        success: Schema.String,
        error: [Schema.String],
      });

      const routes = ActionMcp.layerHttp(
        Action.implement(Fail, () => Effect.fail("failure")),
        { name: "test", version: "0" }
      );

      const result = yield* ActionMcp.client([Fail]).pipe(
        Effect.flatMap((mcp) => Effect.flip(mcp.fail())),
        Effect.provide(Testing.layer(routes))
      );

      expect(result).toBe("failure");

      const failureIn500Body = yield* ActionMcp.client([Fail], {
        url: "/broken",
      }).pipe(
        Effect.flatMap((mcp) => Effect.flip(mcp.fail())),
        Effect.provide(
          Testing.layer(
            HttpRouter.add(
              "POST",
              "/broken",
              HttpServerResponse.text('"failure"', { status: 500 })
            )
          )
        )
      );

      expect(String(failureIn500Body)).toContain('answered 500: "failure"');
    })
  );

  it.effect(
    "returns nothing for an action that returns nothing, over HTTP and MCP alike",
    () =>
      Effect.gen(function* () {
        const Reset = Action.make("reset", {
          description: "Reset",
          readOnly: false,
          caller: Action.Anyone,
        });

        const Http = ActionHttp.make([Reset]);
        const reset = Action.implement(Reset, () => Effect.void);

        const routes = Layer.mergeAll(
          ActionHttp.layer(Http, reset),
          ActionMcp.layerHttp(reset, { name: "test", version: "0" })
        );

        const results = yield* Effect.gen(function* () {
          const client = yield* ActionHttp.client(Http);

          const mcp = yield* ActionMcp.client([Reset]);

          return [yield* client.reset(), yield* mcp.reset()];
        }).pipe(Effect.provide(Testing.layer(routes)));

        expect(results).toStrictEqual([undefined, undefined]);
      })
  );

  it.effect(
    "decodes an error the endpoint's verifier declares, given its authentication, for a protected tool alone",
    () =>
      Effect.gen(function* () {
        class Offline extends Schema.TaggedError<
          Offline,
          { readonly brand: unique symbol }
        >()("Offline", { retryAfter: Schema.Finite }, { httpApiStatus: 503 }) {}

        const Guarded = Authentication.make(
          "mcp-client.Guarded",
          CurrentActor,
          { error: Offline }
        );

        const unavailable = new Offline({ retryAfter: 5 });

        const failures = yield* Effect.all([
          Effect.flatMap(
            ActionMcp.client([WhoAmI, Status], { authentication: Guarded }),
            (mcp) =>
              Effect.all([Effect.flip(mcp.whoAmI()), Effect.flip(mcp.status())])
          ),
          Effect.flatMap(ActionMcp.client([WhoAmI]), (mcp) =>
            Effect.flip(mcp.whoAmI())
          ),
        ]).pipe(
          Effect.provide(
            Testing.layer(async () =>
              Response.json(Schema.encodeSync(Offline)(unavailable), {
                status: 503,
              })
            )
          )
        );

        const undeclared = {
          _tag: "McpCallError",
          reason: {
            _tag: "StatusError",
            status: 503,
            body: JSON.stringify(
              yield* Schema.encodeEffect(Offline)(unavailable)
            ),
          },
        };

        expect(failures).toMatchObject([
          [
            unavailable,
            { ...undeclared, method: "tools/call", target: "status" },
          ],
          { ...undeclared, method: "tools/call", target: "whoAmI" },
        ]);
      })
  );

  const Listed = Action.make("listed", {
    description: "Lists numbers",
    readOnly: true,
    caller: Action.Anyone,
    success: Schema.Array(Schema.Finite),
  });

  const reply = {
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [{ type: "text", text: "[1,2]" }],
      structuredContent: [1, 2],
    },
  };

  const listed = (body: string, contentType: string) =>
    Effect.flatMap(ActionMcp.client([Listed], { url: "/events" }), (mcp) =>
      mcp.listed()
    ).pipe(
      Effect.provide(
        Testing.layer(
          HttpRouter.add(
            "POST",
            "/events",
            HttpServerResponse.text(body, { contentType })
          )
        )
      )
    );

  it.effect(
    "reads the reply from an event stream that carries notifications first",
    () =>
      Effect.gen(function* () {
        const stream = [
          {
            jsonrpc: "2.0",
            method: "notifications/message",
            params: { level: "info", data: "x" },
          },
          reply,
        ]
          .map((message) => `data: ${JSON.stringify(message)}\n\n`)
          .join("");

        expect(yield* listed(stream, "text/event-stream")).toStrictEqual([
          1, 2,
        ]);
      })
  );
});
