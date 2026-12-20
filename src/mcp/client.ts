import { Effect, Schema, Stream } from "effect";
import { McpSchema } from "effect/ai";
import { HttpClient } from "effect/http";
import type { HttpClientError } from "effect/http";

import type {
  Any as Authentication,
  VerifierError,
} from "../authentication/provider.js";
import type * as Action from "../contract/Action.js";
import {
  checked,
  checkedStream,
  sendingJson,
  sentInput,
} from "../contract/call.js";
import type { Call, CheckedMethod } from "../contract/call.js";
import type { ErasedValue } from "../contract/codec.js";
import { gateErrors, projectedErrors } from "../contract/declared.js";
import type { BuiltIn } from "../contract/errors.js";
import type * as Event from "../contract/Event.js";
import { split } from "../contract/listed.js";
import { assertOnce } from "../contract/names.js";
import type { CallOptions, Reporting } from "../contract/progress.js";
import { elementOf, toolSuccessOf } from "../contract/stream.js";
import type { Answer, ToolSuccess } from "../contract/stream.js";
import { watching } from "../contract/watch.js";
import type {
  WatchArgs,
  WatchRequirement,
  WatchResult,
} from "../contract/watch.js";
import { decodedSink } from "./progress.js";
import { defaultPath, errorKey, layoutOf, unliftedFrom } from "./protocol.js";
import {
  callError,
  exchange,
  ProtocolError,
  replyOf,
  UndeclaredError,
  UnexpectedContent,
} from "./reply.js";
import type { Endpoint, McpCallError } from "./reply.js";
import { transportOf } from "./watch.js";

/**
 * Where `client` sends, through what client, and what the endpoint's authentication declares: the
 * client `transformClient` returns may fail with `E` and require `R`.
 */
export interface ClientOptions<
  D extends Authentication | undefined = Authentication | undefined,
  E = HttpClientError.HttpClientError,
  R = never,
> {
  /**
   * The endpoint, resolved by the `HttpClient`: relative under `Testing.layer`. Defaults to `/mcp`,
   * the default `layerHttp` path, so a call to an endpoint on another `path` fails with an
   * `McpCallError` that `answered 404`.
   */
  readonly url?: string;
  /**
   * Wraps the native `HttpClient`, as `ActionHttp.client` takes it: a bearer token is
   * `HttpClient.mapRequest(HttpClientRequest.bearerToken(token))`, and a credential in a scheme
   * an `Authentication` declares
   * `HttpClient.mapRequest((request) => HttpApiClient.securityEncode(request, Auth.security.<name>, credential))`.
   */
  readonly transformClient?: (
    client: HttpClient.HttpClient
  ) => HttpClient.HttpClient.With<E, R>;
  /**
   * The endpoint's descriptor, as `layerHttp` takes it: an error its verifier declares, the
   * endpoint's HTTP answer for a protected tool, is then that error's decoded value, as over
   * `ActionHttp.client`; without it, the call fails with an `McpCallError` whose `reason` is a
   * `StatusError`.
   */
  readonly authentication?: D;
}

type ResultError<A extends Action.Any> =
  | A["error"][number]["Type"]
  | BuiltIn
  | Schema.SchemaError
  | McpCallError;

type CallError<A extends Action.Any, D> =
  | ResultError<A>
  | VerifierError<A, D>["Type"]
  | HttpClientError.HttpClientError;

type WatchError<W extends Event.Any, D> =
  | Event.SubscriptionError
  | BuiltIn
  | VerifierError<W, D>["Type"]
  | Schema.SchemaError
  | HttpClientError.HttpClientError
  | McpCallError;

/**
 * Every action of `Contracts` as `client.<action>(input)`, calling its tool; one answering a
 * stream returns a `Stream` of the elements its tool collected. Where it lists event types,
 * `watch(event, input, options)` subscribes to one. Each call and watch also fails with `E` and
 * requires `R`, what its `transformClient` adds.
 */
export type Client<
  Contracts extends ReadonlyArray<Action.Any | Event.Any>,
  D = undefined,
  E = never,
  R = never,
> = {
  readonly [A in Extract<Contracts[number], Action.Any> as A["name"]]: Call<
    A,
    Answer<A["success"], CallError<A, D> | E, R>
  >;
} & Watching<Extract<Contracts[number], Event.Any>, D, E, R>;

type Watching<Listed extends Event.Any, D, E, R> = [Listed] extends [never]
  ? unknown
  : {
      readonly watch: <
        W extends Listed,
        SE = never,
        const O extends Event.WatchOptions<unknown, boolean> = Pick<
          Event.WatchOptions,
          "synchronize"
        >,
      >(
        event: W,
        ...args: WatchArgs<W, SE, O>
      ) => Stream.Stream<
        WatchResult<W, O>,
        WatchError<W, D> | E | SE,
        R | WatchRequirement<O>
      >;
    };

type Block = McpSchema.CallToolResult["content"][number];

const textOf = (block: Block | undefined): string | undefined =>
  block?.type === "text" ? block.text : undefined;

const decodeReply = replyOf(McpSchema.CallToolResult);

const method = "tools/call";

const resultDecoder = (action: Action.Any) => {
  const { name } = action;
  const success = toolSuccessOf(action.success);
  const layout = layoutOf(success);
  const decodeSuccess = Schema.decodeUnknownEffect(Schema.toCodecJson(success));

  const decodeError = Schema.decodeUnknownEffect(
    Schema.toCodecJson(Schema.Union(projectedErrors(action)))
  );

  return (result: McpSchema.CallToolResult, body = "") =>
    Effect.gen(function* () {
      const firstText = textOf(
        result.content.find((block) => block.type === "text")
      );

      if (result.isError === true) {
        const undeclared = callError(
          method,
          name,
          new UndeclaredError({ text: firstText ?? "" })
        );

        const declared = result._meta?.[errorKey];

        return yield* declared === undefined
          ? Effect.fail(undeclared)
          : decodeError(declared).pipe(
              Effect.mapError(() => undeclared),
              Effect.flatMap(Effect.fail)
            );
      }

      const answersText =
        layout.text !== undefined &&
        result.content.every((block) => block.type === "text");

      if (answersText) {
        return firstText === undefined || result.structuredContent !== undefined
          ? yield* callError(method, name, new UnexpectedContent({ body }))
          : yield* decodeSuccess(firstText);
      }

      if (
        layout.structured !== undefined &&
        result.structuredContent === undefined
      ) {
        return yield* callError(method, name, new UnexpectedContent({ body }));
      }

      return yield* decodeSuccess(unliftedFrom(layout.fields, result));
    });
};

const decodeEnvelope = Schema.decodeUnknownEffect(McpSchema.CallToolResult);

/**
 * Decodes the `result` of a `tools/call` reply already received by another MCP client, not the
 * JSON-RPC message. Uses the same success and failure schemas as `client` without sending a
 * request. For a stream action the success is the collected array.
 *
 * **Gotchas**
 *
 * - An `isError` result without a decodable declared or built-in error fails with `McpCallError` (reason `UndeclaredError`), never a failure inferred from text.
 * - Missing required structured content, or a text answer with no text or with structured content alongside it, fails with `McpCallError` (reason `UnexpectedContent`).
 * - An invalid result envelope or a value that fails the success schema produces `SchemaError`. Diagnostics can contain untrusted tool output.
 */
export function decodeResult<A extends Action.Any>(
  action: A,
  result: unknown
): Effect.Effect<
  A extends Action.Any ? ToolSuccess<A["success"]>["Type"] : never,
  ResultError<A>
>;
export function decodeResult(action: Action.Any, result: unknown) {
  return Effect.flatMap(decodeEnvelope(result), resultDecoder(action));
}

const callTool = (endpoint: Endpoint, action: Action.Any) => {
  const { name } = action;
  const decode = resultDecoder(action);

  return (
    input: Schema.Json,
    sink: Reporting | undefined
  ): Effect.Effect<ErasedValue, unknown, unknown> =>
    Effect.gen(function* () {
      const { reply, body } = yield* exchange(
        endpoint,
        method,
        name,
        {
          arguments: input,
          ...(sink === undefined
            ? {}
            : { _meta: { progressToken: "progress" } }),
        },
        decodeReply,
        sink
      );

      if ("error" in reply) {
        return yield* callError(
          method,
          name,
          new ProtocolError({
            code: reply.error.code,
            message: reply.error.message,
          })
        );
      }

      return yield* decode(reply.result, body);
    });
};

/**
 * A client of an MCP endpoint served by `layerHttp`, one method per action calling
 * its tool with one stateless request, as `ActionHttp.client` calls routes: the input is
 * encoded with the action's schema, and the success decoded from its structured content, each
 * media field from the blocks whose `_meta` names it, a success that is media, or whose
 * every field is, from its blocks alone, and a success whose schema encodes only to a string
 * from its text block; a union of the two from its image blocks when it has any, else its text. A declared error the tool returns, the action's own or a refusal, is its
 * decoded value, read from the result's `_meta`, and so is a refusal the endpoint's authentication answers
 * with: a test telling a 401 or 403 from a tool result asserts the status of a request `request`
 * builds. The argument may be omitted when `{}` is a valid input. Where `contracts` lists event
 * types, `watch` subscribes to one as `Action.client`'s does, holding `events/stream` open, or
 * polling `events/poll` with `mode: "poll"` or where the endpoint cannot push. Requires the
 * native `HttpClient`, such as the one `Testing.layer` provides.
 *
 * **Gotchas**
 *
 * - It drops undeclared input fields as it encodes, and fails with `InvalidInput`, sending nothing, for an input that does not encode.
 * - A call of an action answering a stream returns a `Stream` of the elements its tool collected, the first arriving once the whole stream has ended on the server.
 * - A watch of an event the endpoint does not serve fails with `Event.SubscriptionError`, reason `NotServed`, as an endpoint serving events answers its first request; one serving none answers `events/*` with a 404, failing with `McpCallError`'s `StatusError`.
 * - A watch reconnects after the transport fails, a status such as 503, `Action.Unavailable`, or 60 seconds without an answer or a frame, a second later and doubling to 30 seconds, each reconnect logged as a warning; any other failure ends it.
 * - A call given `onProgress` sends a `progressToken` and reads each `notifications/progress` as its frame arrives; a call without one sends none, so the endpoint sends no progress.
 */
export function client<
  const Contracts extends ReadonlyArray<Action.Any | Event.Any>,
  D extends Authentication | undefined = undefined,
>(
  contracts: Contracts,
  options?: ClientOptions<D>
): Effect.Effect<Client<Contracts, D>, never, HttpClient.HttpClient>;
export function client<
  const Contracts extends ReadonlyArray<Action.Any | Event.Any>,
  E,
  R,
  D extends Authentication | undefined = undefined,
>(
  contracts: Contracts,
  options: ClientOptions<D, E, R>
): Effect.Effect<Client<Contracts, D, E, R>, never, HttpClient.HttpClient>;
export function client(
  contracts: ReadonlyArray<Action.Any | Event.Any>,
  {
    url = defaultPath,
    transformClient,
    authentication,
  }:
    | ClientOptions
    | ClientOptions<Authentication | undefined, unknown, unknown> = {}
): Effect.Effect<unknown, never, HttpClient.HttpClient> {
  const { actions, events } = split(contracts);

  assertOnce("action", actions);
  assertOnce("event", events);

  return Effect.map(HttpClient.HttpClient, (native) => {
    const http =
      transformClient === undefined ? native : transformClient(native);

    const watch = (
      event: Event.Any,
      input?: Event.Any["input"]["Type"],
      options?: Event.WatchOptions<unknown, boolean>
    ) =>
      Stream.unwrap(
        Effect.map(sentInput(event, input), ({ json }) =>
          watching(
            transportOf(
              {
                http,
                url,
                event,
                refusedWith: gateErrors(authentication, event.caller),
              },
              json,
              options?.synchronize
            ),
            options
          )
        )
      );

    return {
      ...Object.fromEntries(
        actions.map((action): readonly [string, CheckedMethod<unknown>] => {
          const endpoint = {
            http,
            url,
            refusedWith: gateErrors(authentication, action.caller),
          };

          const sinkOf = (onProgress: CallOptions<unknown>["onProgress"]) =>
            decodedSink(action.progress, onProgress);

          const call = callTool(endpoint, action);

          if (elementOf(action.success) !== undefined) {
            return [
              action.name,
              checkedStream(action, sendingJson, (input, onProgress) =>
                Stream.fromIterableEffect(
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
                  call(input, sinkOf(onProgress)) as Effect.Effect<
                    readonly ErasedValue[],
                    unknown,
                    unknown
                  >
                )
              ),
            ];
          }

          return [
            action.name,
            checked(action, sendingJson, (input, onProgress) =>
              call(input, sinkOf(onProgress))
            ),
          ];
        })
      ),
      ...(events.length === 0 ? {} : { watch }),
    };
  });
}
