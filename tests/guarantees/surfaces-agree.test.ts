import { describe, expect, it } from "@effect/vitest";
import {
  Arbitrary,
  Context,
  Effect,
  Layer,
  Redacted,
  Schema,
  Stream,
  Struct,
} from "effect";
import { CliError } from "effect/cli";
import type { HttpClientResponse } from "effect/http";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { exec, logged } from "../support/cli-services.js";
import { as, rawToolCall, send, withBearer } from "../support/requests.js";

const jsonTextOf = <T, E>(schema: Schema.Codec<T, E>) =>
  Schema.fromJsonString(Schema.toCodecJson(schema));

const sentAsJsonText = <T, E>(schema: Schema.Codec<T, E>) => {
  const text = jsonTextOf(schema);
  const encode = Schema.encodeSync(text);
  const decode = Schema.decodeSync(text);

  return (value: T) => decode(encode(value));
};

const modelArgumentsOf = <T, E>(schema: Schema.Codec<T, E>) => {
  const encode = Schema.encodeEffect(jsonTextOf(schema));
  const parse = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

  return (value: T) => Effect.flatMap(encode(value), parse);
};

const Payload = Schema.Struct({
  text: Schema.String,
  amount: Schema.Finite,
  count: Schema.Int,
  enabled: Schema.Boolean,
  note: Schema.optional(Schema.String),
  level: Schema.Literals(["low", "high"]),
  owner: Schema.Struct({
    name: Schema.String,
    weight: Schema.optionalKey(Schema.Finite),
  }),
  tags: Schema.Array(Schema.String),
});

class Rejected extends Schema.TaggedError<
  Rejected,
  { readonly brand: unique symbol }
>()("Rejected", {
  reason: Schema.String,
  code: Schema.Int,
  retryable: Schema.Boolean,
  detail: Schema.optionalKey(Schema.String),
}) {}

class OverLimit extends Schema.TaggedError<
  OverLimit,
  { readonly brand: unique symbol }
>()("OverLimit", {
  limit: Schema.Finite,
  tags: Schema.Array(Schema.String),
}) {}

const Failure = Schema.Union([
  Rejected,
  OverLimit,
  Action.InvalidInput,
  Action.Unauthenticated,
  Action.Forbidden,
]);

const failureAsJson = Schema.encodeUnknownSync(Schema.toCodecJson(Failure));

const FailureInput = Schema.Struct({ failure: Failure });

class Caller extends Context.Service<Caller, string>()(
  "surfaces-agree/Caller"
) {}

const SignedIn = Authentication.make("surfaces-agree.SignedIn", Caller, {
  principal: (caller) => caller,
});

const signIn = Authentication.layer(SignedIn, ({ credential: token }) =>
  Effect.succeed(Redacted.value(token))
);

const token = "caller";

const asCaller = Effect.provideService(Caller, token);

const Echo = Action.make("echo", {
  description: "Return the input as the success.",
  readOnly: true,
  caller: Action.Anyone,
  input: Payload,
  success: Payload,
});

const Fail = Action.make("fail", {
  description: "Fail with the error the input carries.",
  readOnly: true,
  caller: Caller,
  input: FailureInput,
  success: Schema.Void,
  error: [Rejected, OverLimit],
});

const app = Action.implement(
  [Echo, Fail],
  { echo: Effect.succeed, fail: ({ failure }) => Effect.fail(failure) },
  { authorize: Action.allowAll }
);

const Http = ActionHttp.make([Echo, Fail], { authentication: SignedIn });

const Rpc = ActionRpc.make([Echo, Fail], { authentication: SignedIn });

const routes = Layer.mergeAll(
  ActionHttp.layer(Http, app),
  ActionMcp.layerHttp(app, {
    name: "surfaces",
    version: "0",
    authentication: SignedIn,
  }),
  ActionRpc.layer(Rpc, app).pipe(
    Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
    Layer.provide(RpcSerialization.layerJson)
  )
).pipe(Layer.provide(signIn));

const tools = ActionToolkit.make(app);

const comparedSurfaces = Layer.mergeAll(
  RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
    Layer.provide(RpcSerialization.layerJson),
    Layer.provideMerge(Testing.layer(routes))
  ),
  tools.layer
);

const echoArguments = modelArgumentsOf(Payload);

const failArguments = modelArgumentsOf(FailureInput);

const successOnEachSurface = (input: typeof Payload.Type) =>
  Effect.gen(function* () {
    const http = yield* ActionHttp.client(Http);
    const rpc = yield* ActionRpc.client(Rpc);
    const mcp = yield* ActionMcp.client([Echo, Fail]);
    const inProcess = yield* Action.client(app);
    const toolkit = yield* tools.toolkit;

    const [toolResult] = yield* Effect.flatMap(
      toolkit.handle("echo", yield* echoArguments(input)),
      Stream.runCollect
    );

    return {
      http: yield* http.echo(input),
      rpc: yield* rpc.echo(input),
      mcp: yield* mcp.echo(input),
      toolkit: toolResult?.isFailure === false ? toolResult.result : toolResult,
      inProcess: yield* inProcess.echo(input),
    };
  }).pipe(Effect.provide(comparedSurfaces));

const failCommand = ActionCli.command(app, Fail);

const encodedFailure = Schema.encodeEffect(jsonTextOf(Failure));

const decodeFailureText = Schema.decodeUnknownEffect(jsonTextOf(Failure));

const ToolFailure = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
      _meta: Schema.Struct({
        "io.github.gjermundgaraba.effect-actions/error": Schema.Json,
      }),
    }),
  })
);

const modelTextAndEncodingOf = (
  response: HttpClientResponse.HttpClientResponse
) =>
  Effect.flatMap(response.text, (body) =>
    response.status === 200
      ? Effect.map(Schema.decodeEffect(ToolFailure)(body), ({ result }) => ({
          text: result.content[0]?.text,
          encoded: JSON.stringify(
            result._meta["io.github.gjermundgaraba.effect-actions/error"]
          ),
        }))
      : Effect.succeed({ text: undefined, encoded: body })
  );

const failureOnEachSurface = (failure: typeof Failure.Type) =>
  Effect.gen(function* () {
    const raw = yield* Effect.flatMap(
      send(
        withBearer(
          rawToolCall("fail", yield* failArguments({ failure })),
          token
        )
      ),
      modelTextAndEncodingOf
    );

    const http = yield* ActionHttp.client(Http, as(token));
    const rpc = yield* ActionRpc.client(Rpc);
    const mcp = yield* ActionMcp.client([Echo, Fail], as(token));
    const inProcess = yield* Action.client(app);
    const toolkit = yield* tools.toolkit;

    const [toolResult] = yield* Effect.flatMap(
      toolkit.handle("fail", yield* failArguments({ failure })),
      Stream.runCollect
    ).pipe(asCaller);

    return {
      modelText: raw.text,
      surfaces: {
        http: yield* Effect.flip(http.fail({ failure })),
        rpc: yield* Effect.flip(
          rpc
            .fail({ failure })
            .pipe(RpcClient.withHeaders({ authorization: `Bearer ${token}` }))
        ),
        mcp: yield* Effect.flip(mcp.fail({ failure })),
        rawMcp: yield* decodeFailureText(raw.encoded),
        toolkit:
          toolResult?.isFailure === true ? toolResult.result : toolResult,
        inProcess: yield* Effect.flip(
          inProcess.fail({ failure }).pipe(asCaller)
        ),
        cli: yield* exec(failCommand, [
          "--failure",
          yield* encodedFailure(failure),
        ]).pipe(
          asCaller,
          Effect.flip,
          Effect.flatMap((error) =>
            error instanceof CliError.UserError
              ? decodeFailureText(error.userMessage)
              : Effect.die(error)
          )
        ),
      },
    };
  }).pipe(Effect.provide(comparedSurfaces));

const Flat = Schema.Struct(
  Struct.pick(Payload.fields, ["text", "amount", "count", "enabled"])
);

const FlatEcho = Action.make("flatEcho", {
  description: "Return the flat input as the success.",
  readOnly: true,
  caller: Action.Anyone,
  input: Flat,
  success: Flat,
});

const flatCommand = ActionCli.command(
  Action.implement(FlatEcho, Effect.succeed),
  FlatEcho
);

const attachedFlagsOf = ({
  text,
  amount,
  count,
  enabled,
}: typeof Flat.Type) => [
  `--text=${text}`,
  `--amount=${amount}`,
  `--count=${count}`,
  ...(enabled ? ["--enabled"] : []),
];

const FlagLikePrefix = Schema.Literals([
  "",
  "-",
  "--",
  "-t",
  "--text",
  "--help",
  "=",
  " ",
  "\t",
  "\n",
]);

const flatInputsWithFlagLikeText = Arbitrary.all([
  Arbitrary.schema(Flat),
  Arbitrary.schema(FlagLikePrefix),
]).pipe(
  Arbitrary.map(([input, prefix]) => ({
    ...input,
    text: `${prefix}${input.text}`,
  }))
);

const printedFlat = Schema.decodeUnknownEffect(Schema.fromJsonString(Flat));

describe("surfaces answer one call alike", () => {
  it.effect.prop(
    "succeeds over HTTP, RPC, MCP, the Toolkit and in process with the generated input it echoes, as JSON text carries it",
    [Arbitrary.schema(Payload)],
    ([input]) =>
      Effect.map(successOnEachSurface(input), (answers) => {
        const sent = sentAsJsonText(Payload)(input);

        for (const [surface, answer] of Object.entries(answers)) {
          expect(answer, surface).toStrictEqual(sent);
        }
      }),
    { timeout: 30_000, arbitrary: { runs: 200 } }
  );

  it.effect.prop(
    "fails over HTTP, RPC, MCP, raw MCP, the Toolkit, in process and as a command with the generated declared error, as JSON text carries it, its message included, and shows a model its message",
    [Arbitrary.schema(Failure)],
    ([failure]) =>
      Effect.map(failureOnEachSurface(failure), ({ surfaces, modelText }) => {
        const sent = sentAsJsonText(Failure)(failure);
        const encoded = failureAsJson(sent);

        for (const [surface, answer] of Object.entries(surfaces)) {
          expect(answer, surface).toStrictEqual(sent);
          expect(failureAsJson(answer), surface).toStrictEqual(encoded);
        }

        if (modelText !== undefined) {
          expect(modelText).toBe(
            "message" in failure && failure.message !== ""
              ? failure.message
              : JSON.stringify(encoded)
          );
        }
      }),
    { timeout: 30_000, arbitrary: { runs: 200 } }
  );

  it.effect.prop(
    "prints the generated input its command's attached flags carry, flag-like text included",
    [flatInputsWithFlagLikeText],
    ([input]) =>
      Effect.gen(function* () {
        const [, lines] = yield* logged(
          exec(flatCommand, attachedFlagsOf(input))
        );

        expect(yield* printedFlat(lines.join("\n"))).toStrictEqual(
          sentAsJsonText(Flat)(input)
        );
      }),
    { arbitrary: { runs: 500 } }
  );
});
