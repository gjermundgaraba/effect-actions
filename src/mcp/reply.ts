import {
  Array,
  Effect,
  Match,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/encoding";
import type {
  HttpClient,
  HttpClientError,
  HttpClientResponse,
} from "effect/http";

import type * as Action from "../contract/Action.js";
import type { Reporting } from "../contract/progress.js";
import { WireError } from "./events.js";
import { progressOf } from "./progress.js";
import { request } from "./request.js";

export const replyOf = <A, I>(success: Schema.Codec<A, I>) =>
  Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Union([
        Schema.Struct({ result: success }),
        Schema.Struct({ error: WireError }),
      ])
    )
  );

export class StatusError extends Schema.TaggedError<
  StatusError,
  { readonly brand: unique symbol }
>()("StatusError", {
  status: Schema.Int,
  body: Schema.String,
}) {}

export class ProtocolError extends Schema.TaggedError<
  ProtocolError,
  { readonly brand: unique symbol }
>()("ProtocolError", {
  code: Schema.Finite,
  message: Schema.String,
}) {}

export class NoReply extends Schema.TaggedError<
  NoReply,
  { readonly brand: unique symbol }
>()("NoReply", {
  body: Schema.String,
}) {}

export class UndeclaredError extends Schema.TaggedError<
  UndeclaredError,
  { readonly brand: unique symbol }
>()("UndeclaredError", {
  text: Schema.String,
}) {}

export class UnexpectedContent extends Schema.TaggedError<
  UnexpectedContent,
  { readonly brand: unique symbol }
>()("UnexpectedContent", {
  body: Schema.String,
}) {}

export class FrameTooLarge extends Schema.TaggedError<
  FrameTooLarge,
  { readonly brand: unique symbol }
>()("FrameTooLarge", {
  maxEventSize: Schema.Int,
}) {}

const Reason = Schema.Union([
  StatusError,
  ProtocolError,
  NoReply,
  UndeclaredError,
  UnexpectedContent,
  FrameTooLarge,
]);

const sentenceOf = Match.typeTags<(typeof Reason)["Type"], string>()({
  StatusError: ({ status, body }) => `answered ${status}: ${body}`,
  ProtocolError: ({ code, message }) => `failed with ${code}: ${message}`,
  NoReply: ({ body }) => `had no reply: ${body}`,
  UndeclaredError: ({ text }) => `returned an error: ${text}`,
  UnexpectedContent: ({ body }) =>
    `returned content that does not fit its success: ${body}`,
  FrameTooLarge: ({ maxEventSize }) =>
    `sent more than ${maxEventSize} characters of an event stream with no frame ending`,
});

/**
 * An answer a client cannot read as the contract's: `method` is the request, `tools/call` or an
 * `events/*` one, `target` the tool or event it named, and `reason` says what was wrong, with what
 * the endpoint sent, so a caller branches on it with
 * `Effect.catchReason("McpCallError", "StatusError", ...)`. `message` names all three.
 * Structured content that does not decode as the success is a `SchemaError` instead, and a
 * request that fails an `HttpClientError`.
 *
 * **Gotchas**
 *
 * - `returned an error: Invalid parameters for tool …`, an `UndeclaredError`, from a call its types allowed: the endpoint serves another contract under that name; give `client` the served contract value.
 * - `FrameTooLarge` limits what is held unended, as Effect's SSE parser checks it after each chunk: a frame larger than `maxEventSize` that ends within the chunk carrying it is read.
 */
export class McpCallError extends Schema.TaggedError<
  McpCallError,
  { readonly brand: unique symbol }
>()("McpCallError", {
  method: Schema.String,
  target: Schema.String,
  reason: Reason,
  message: Schema.String,
}) {}

export const callError = (
  method: string,
  target: string,
  reason: (typeof Reason)["Type"]
): McpCallError =>
  new McpCallError({
    method,
    target,
    reason,
    message: `MCP ${method} "${target}" ${sentenceOf(reason)}`,
  });

export const isEventStream = (
  response: HttpClientResponse.HttpClientResponse
) => (response.headers["content-type"] ?? "").startsWith("text/event-stream");

export const framesOf = (
  method: string,
  name: string,
  response: HttpClientResponse.HttpClientResponse
): Stream.Stream<string, McpCallError | HttpClientError.HttpClientError> =>
  Stream.suspend(() => {
    const data: string[] = [];

    const parser = Sse.makeParser((event) => {
      if (Predicate.isTagged(event, "Event")) {
        data.push(event.data);
      }
    });

    return Stream.decodeText(response.stream).pipe(
      Stream.mapEffect((chunk) => {
        const error = parser.feed(chunk);

        return error === undefined
          ? Effect.succeed(data.splice(0))
          : Effect.fail(
              callError(
                method,
                name,
                new FrameTooLarge({ maxEventSize: error.reason.maxEventSize })
              )
            );
      }),
      Stream.flattenIterable
    );
  });

const bodyOf = (
  method: string,
  name: string,
  response: HttpClientResponse.HttpClientResponse,
  sink?: Reporting
): Effect.Effect<
  readonly string[],
  McpCallError | HttpClientError.HttpClientError
> =>
  isEventStream(response)
    ? Stream.runCollect(
        Stream.filterEffect(framesOf(method, name, response), (data) =>
          Option.match(progressOf(data), {
            onNone: () => Effect.succeed(true),
            onSome: (value) =>
              sink === undefined
                ? Effect.succeed(false)
                : Effect.as(sink.progress(value), false),
          })
        )
      )
    : Effect.map(response.text, (text) => [text]);

export const failWith = (
  errors: Action.Errors,
  text: string,
  otherwise: McpCallError
) =>
  Schema.decodeEffect(
    Schema.fromJsonString(Schema.toCodecJson(Schema.Union(errors)))
  )(text).pipe(
    Effect.mapError(() => otherwise),
    Effect.flatMap(Effect.fail)
  );

export interface Endpoint<R = unknown> {
  readonly http: Pick<HttpClient.HttpClient.With<unknown, R>, "execute">;
  readonly url: string;
  readonly refusedWith: Action.Errors;
}

interface Call {
  readonly method: string;
  readonly name: string;
  readonly params: { readonly [key: string]: Schema.Json };
}

export const sent = <R>(
  { http, url, refusedWith }: Endpoint<R>,
  { method, name, params }: Call
): Effect.Effect<HttpClientResponse.HttpClientResponse, unknown, R> =>
  Effect.filterOrElse(
    http.execute(request(method, { name, ...params }, { url })),
    (response) => response.status === 200,
    (response) =>
      Effect.flatMap(response.text, (body) =>
        failWith(
          refusedWith,
          body,
          callError(
            method,
            name,
            new StatusError({ status: response.status, body })
          )
        )
      )
  );

export const exchange = <A, R>(
  endpoint: Endpoint<R>,
  call: Call,
  decodeReply: (message: string) => Option.Option<A>,
  sink?: Reporting
): Effect.Effect<{ readonly reply: A; readonly body: string }, unknown, R> =>
  Effect.gen(function* () {
    const { method, name } = call;
    const response = yield* sent(endpoint, call);
    const messages = yield* bodyOf(method, name, response, sink);

    const body = Array.join(messages, "\n");

    const maybeReply = Array.findLast(messages, (message) =>
      decodeReply(message)
    );

    return Option.isNone(maybeReply)
      ? yield* callError(method, name, new NoReply({ body }))
      : { reply: maybeReply.value, body };
  });
