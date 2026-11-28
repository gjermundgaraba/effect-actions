import { Effect, Option, Predicate, Schema, Stream } from "effect";
import { McpClient, McpSchema } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { HttpClientRequest, HttpClientError } from "effect/http";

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
import { Anyone } from "../contract/caller.js";
import { projectedErrors } from "../contract/declared.js";
import { Refusal } from "../contract/errors.js";
import type { BuiltIn } from "../contract/errors.js";
import type * as Event from "../contract/Event.js";
import { liftOf } from "../contract/lift.js";
import { split } from "../contract/listed.js";
import { assertOnce } from "../contract/names.js";
import type { CallOptions, Reporting } from "../contract/progress.js";
import { elementOf } from "../contract/stream.js";
import type { Answer } from "../contract/stream.js";
import { watching } from "../contract/watch.js";
import type { WatchArgs, WatchRequirement } from "../contract/watch.js";
import { decodedSink, progressOf } from "./progress.js";
import {
  defaultPath,
  errorKey,
  httpProtocol,
  isText,
  unliftedFrom,
} from "./protocol.js";
import {
  callError,
  failWith,
  framesOf,
  FrameTooLarge,
  NoReply,
  UnexpectedContent,
  ProtocolError,
  StatusError,
  UndeclaredError,
} from "./reply.js";
import type { McpCallError } from "./reply.js";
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
   * `HttpClient.mapRequest(HttpClientRequest.bearerToken(token))`.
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

type CallError<A extends Action.Any, D> =
  | A["error"][number]["Type"]
  | VerifierError<A, D>["Type"]
  | BuiltIn
  | Schema.SchemaError
  | HttpClientError.HttpClientError
  | McpCallError;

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
        const O extends Event.WatchOptions<unknown> = {},
      >(
        event: W,
        ...args: WatchArgs<W, SE, O>
      ) => Stream.Stream<
        Event.Received<W>,
        WatchError<W, D> | E | SE,
        R | WatchRequirement<O>
      >;
    };

type Block = McpSchema.CallToolResult["content"][number];

const textOf = (block: Block | undefined): string | undefined =>
  block?.type === "text" ? block.text : undefined;

const maxEventSize = 10 * 1024 * 1024;

const method = "tools/call";

const bodilessStatuses = new Set([204, 205, 304]);

const serverRequestOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Union([Schema.String, Schema.Finite]),
      method: Schema.String,
    })
  )
);

interface AnswerSeen {
  readonly frames: string[];
  failure?: unknown;
}

type Sending = Pick<HttpClient.HttpClient.With<unknown, unknown>, "execute">;

const recordingAnswerAndProgress = (
  http: Sending,
  answered: AnswerSeen,
  name: string,
  sink: Reporting | undefined
) =>
  HttpClient.makeWith(
    (request: Effect.Effect<HttpClientRequest.HttpClientRequest>) =>
      Effect.flatMap(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, effecttsgo/unsafe-effect-type-assertion
        Effect.flatMap(request, http.execute) as Effect.Effect<
          HttpClientResponse.HttpClientResponse,
          HttpClientError.HttpClientError
        >,
        (response) => {
          const rebuilt = (body: ConstructorParameters<typeof Response>[0]) =>
            HttpClientResponse.fromWeb(
              response.request,
              new Response(
                bodilessStatuses.has(response.status) ? null : body,
                {
                  status: response.status,
                  headers: response.headers,
                }
              )
            );

          if (
            !(response.headers["content-type"] ?? "")
              .toLowerCase()
              .startsWith("text/event-stream")
          ) {
            return Effect.map(response.text, (text) => {
              answered.frames.push(text);

              return rebuilt(text);
            });
          }

          const frames = framesOf(method, name, response).pipe(
            Stream.filterEffect((data) =>
              Option.match(progressOf(data), {
                onNone: () =>
                  Effect.sync(() => {
                    answered.frames.push(data);

                    return Option.isNone(serverRequestOf(data));
                  }),
                onSome: (value) =>
                  sink === undefined
                    ? Effect.succeed(false)
                    : Effect.as(sink.progress(value), false),
              })
            ),
            Stream.map(
              (data) =>
                `${data
                  .split("\n")
                  .map((line) => `data: ${line}`)
                  .join("\n")}\n\n`
            ),
            Stream.encodeText,
            Stream.catch((error) => {
              answered.failure = error;

              return Stream.empty;
            })
          );

          return Effect.map(Stream.toReadableStreamEffect(frames), rebuilt);
        }
      ),
    Effect.succeed
  );

const discovered = {
  supportedVersions: [httpProtocol.protocolVersion],
  capabilities: { tools: {} },
  ttlMs: 0,
  cacheScope: "private",
  resultType: "complete",
};

const discoveringLocallyAsId1WithProgressToken = (
  inner: McpClient.Transport,
  progress: boolean
): McpClient.Transport => ({
  ...inner,
  request: (message, tool) =>
    message.method === "server/discover"
      ? Effect.succeed({ jsonrpc: "2.0", id: message.id, result: discovered })
      : inner.request(
          {
            ...message,
            id: 1,
            params: progress
              ? {
                  ...message.params,
                  _meta: {
                    ...(Predicate.isReadonlyObject(message.params?.["_meta"])
                      ? message.params["_meta"]
                      : {}),
                    progressToken: "progress",
                  },
                }
              : message.params,
          },
          tool
        ),
});

const resultOf = (
  http: Sending,
  url: string,
  name: string,
  refusedWith: Action.Errors,
  input: Schema.Json,
  sink: Reporting | undefined
) => {
  const answered: AnswerSeen = { frames: [] };
  const body = () => answered.frames.join("\n");

  const called = Effect.scoped(
    Effect.gen(function* () {
      const transport = yield* McpClient.http({
        url,
        protocol: httpProtocol,
        maxMessageBytes: maxEventSize,
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          recordingAnswerAndProgress(http, answered, name, sink)
        )
      );

      const mcp = yield* McpClient.make({
        name: "effect-actions",
        version: "0",
      }).pipe(
        Effect.provideService(
          McpClient.Transport,
          discoveringLocallyAsId1WithProgressToken(
            transport,
            sink !== undefined
          )
        )
      );

      return yield* mcp.callTool({
        tool: new McpSchema.Tool({ name, inputSchema: { type: "object" } }),
        arguments: Predicate.isReadonlyObject(input) ? input : {},
      });
    })
  );

  return Effect.map(
    called.pipe(
      Effect.catch((error): Effect.Effect<never, unknown, unknown> => {
        const { reason } = error;

        if (answered.failure !== undefined) {
          return Effect.fail(answered.failure);
        }

        switch (reason._tag) {
          case "HttpError": {
            return failWith(
              refusedWith,
              body(),
              callError(
                method,
                name,
                new StatusError({ status: reason.status, body: body() })
              )
            );
          }

          case "ProtocolError": {
            return Effect.fail(
              callError(
                method,
                name,
                reason.code === undefined
                  ? new NoReply({ body: body() })
                  : new ProtocolError({
                      code: reason.code,
                      message: reason.description ?? "",
                    })
              )
            );
          }

          case "TransportError": {
            return reason.cause === undefined
              ? Effect.fail(
                  callError(method, name, new NoReply({ body: body() }))
                )
              : Effect.fail(reason.cause);
          }

          case "LimitError": {
            return Effect.fail(
              callError(method, name, new FrameTooLarge({ maxEventSize }))
            );
          }

          case "InputRequiredError":
          case "ValidationError": {
            return Effect.fail(
              callError(method, name, new UnexpectedContent({ body: body() }))
            );
          }

          case "ClosedError":
          case "ConfigurationError":
          case "TimeoutError":
          case "ToolError":
          case "UnsupportedError": {
            return Effect.die(error);
          }
        }
      })
    ),
    (result) => ({ result, body: body() })
  );
};

const callTool = <S extends Action.Any["success"]>(
  client: Sending,
  url: string,
  action: Action.Any,
  success: S,
  refusedWith: Action.Errors,
  input: Schema.Json,
  sink: Reporting | undefined
): Effect.Effect<S["Type"], unknown, unknown> => {
  const { name } = action;
  const lift = liftOf(success);

  return Effect.gen(function* () {
    const { result, body: text } = yield* resultOf(
      client,
      url,
      name,
      refusedWith,
      input,
      sink
    );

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
        : failWith(
            projectedErrors(action),
            JSON.stringify(declared),
            undeclared
          );
    }

    if (lift.fields.length === 0 && isText(success)) {
      if (firstText === undefined || result.structuredContent !== undefined) {
        return yield* callError(
          method,
          name,
          new UnexpectedContent({ body: text })
        );
      }

      return yield* Schema.decodeEffect(Schema.toCodecJson(success))(firstText);
    }

    if (result.structuredContent === undefined && lift.rest !== undefined) {
      return yield* callError(
        method,
        name,
        new UnexpectedContent({ body: text })
      );
    }

    return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(success))(
      unliftedFrom(lift, result)
    );
  });
};

/**
 * A client of an MCP endpoint served by `layerHttp`, one method per action calling
 * its tool with one stateless request, as `ActionHttp.client` calls routes: the input is
 * encoded with the action's schema, and the success decoded from its structured content, each
 * media field from the blocks whose `_meta` names it, a success that is media, or whose
 * every field is, from its blocks alone, and a success whose schema encodes only to a string
 * from its text block. A declared error the tool returns, the action's own or a refusal, is its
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
 * - A reply over 10 MiB, as JSON or one event-stream frame, fails with `McpCallError`'s `FrameTooLarge`, though the endpoint sent it whole.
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

  const refusedWith = (contract: Pick<Action.Any, "caller">): Action.Errors => [
    ...Refusal.members,
    ...(contract.caller === Anyone ? [] : (authentication?.error ?? [])),
  ];

  return Effect.map(HttpClient.HttpClient, (native) => {
    const http =
      transformClient === undefined ? native : transformClient(native);

    const watch = (
      event: Event.Any,
      input?: Event.Any["input"]["Type"],
      options?: Event.WatchOptions<unknown>
    ) =>
      Stream.unwrap(
        Effect.map(sentInput(event, input), ({ json }) =>
          watching(
            transportOf(
              { http, url, event, refusedWith: refusedWith(event) },
              json
            ),
            options
          )
        )
      );

    return {
      ...Object.fromEntries(
        actions.map((action): readonly [string, CheckedMethod<unknown>] => {
          const call = <S extends Action.Any["success"]>(
            success: S,
            input: Schema.Json,
            onProgress: CallOptions<unknown>["onProgress"]
          ) =>
            callTool(
              http,
              url,
              action,
              success,
              refusedWith(action),
              input,
              decodedSink(action.progress, onProgress)
            );

          const element = elementOf(action.success);

          if (element !== undefined) {
            const elements = Schema.Array(element);

            return [
              action.name,
              checkedStream(action, sendingJson, (input, onProgress) =>
                Stream.fromIterableEffect(call(elements, input, onProgress))
              ),
            ];
          }

          return [
            action.name,
            checked(action, sendingJson, (input, onProgress) =>
              call(action.success, input, onProgress)
            ),
          ];
        })
      ),
      ...(events.length === 0 ? {} : { watch }),
    };
  });
}
