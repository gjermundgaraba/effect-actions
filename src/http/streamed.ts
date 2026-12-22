import {
  Cause,
  Duration,
  Effect,
  ErrorReporter,
  Queue,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/encoding";
import { HttpServerRequest } from "effect/http";
import { HttpApiSchema } from "effect/http-api";

import type * as Action from "../contract/Action.js";
import type { Codec, ErasedValue } from "../contract/codec.js";
import type {
  ErasedHandler,
  ErasedStreamHandler,
} from "../contract/dispatch.js";
import { answerFrom, elementsFrom, Progressed } from "../contract/progress.js";
import type { CallOptions } from "../contract/progress.js";
import { concealed } from "../contract/reported.js";
import type { StreamOf } from "../contract/stream.js";

interface Sent {
  readonly event: "progress" | "element" | "final";
  readonly data: unknown;
}

const jsonOf = <D extends Codec>(data: D) =>
  Schema.fromJsonString(Schema.toCodecJson(data));

const eventOf = <const N extends Sent["event"], D extends Codec>(
  event: N,
  data: D
) =>
  Schema.Struct({
    id: Schema.optional(Schema.String),
    event: Schema.Literal(event),
    data: jsonOf(data),
  });

type EventOf<N extends Sent["event"], D extends Codec> = ReturnType<
  typeof eventOf<N, D>
>;

export type SuccessOf<A extends Action.Any, E extends Schema.Top> =
  A["success"] extends StreamOf<infer Element>
    ? HttpApiSchema.StreamSse<
        Schema.Union<
          A["progress"] extends Codec
            ? readonly [
                EventOf<"element", Element>,
                EventOf<"progress", A["progress"]>,
              ]
            : readonly [EventOf<"element", Element>]
        >,
        E
      >
    : A["progress"] extends Codec
      ? | Schema.toCodecJson<A["success"]>
        | HttpApiSchema.StreamSse<
            Schema.Union<
              readonly [
                EventOf<"progress", A["progress"]>,
                EventOf<"final", A["success"]>,
              ]
            >,
            E
          >
      : Schema.toCodecJson<A["success"]>;

const keepAliveEvery = Duration.seconds(15);

export const answeredWithProgress = (success: Action.Any["success"]) =>
  HttpApiSchema.isNoContent(success.ast) ? HttpApiSchema.NoContent : success;

export const progressStreamOf = (
  progress: Codec,
  success: Action.Any["success"],
  errors: readonly Schema.Top[]
) =>
  HttpApiSchema.StreamSse({
    events: Schema.Union([
      eventOf("progress", progress),
      eventOf("final", success),
    ]),
    error: Schema.Union(errors),
    keepAlive: keepAliveEvery,
  });

export const elementStreamOf = (
  element: Codec,
  progress: Codec | undefined,
  errors: readonly Schema.Top[]
) =>
  HttpApiSchema.StreamSse({
    events: Schema.Union(
      progress === undefined
        ? [eventOf("element", element)]
        : [eventOf("element", element), eventOf("progress", progress)]
    ),
    error: Schema.Union(errors),
    keepAlive: keepAliveEvery,
  });

export const servedStreamOf = (errors: readonly Schema.Top[]) =>
  HttpApiSchema.StreamSse({
    events: Sse.EventEncoded,
    error: Schema.Union(errors),
    keepAlive: keepAliveEvery,
  });

const encodedAs = (event: Sent["event"], schema: Codec) => {
  const encode = Schema.encodeUnknownEffect(jsonOf(schema));

  return (value: ErasedValue): Effect.Effect<Sse.EventEncoded> =>
    Effect.map(Effect.orDie(encode(value)), (data) => ({ event, data }));
};

const gatedOnFirst = (sent: Queue.Queue<Sse.EventEncoded, unknown>) =>
  Effect.map(
    Effect.catchIf(Queue.take(sent), Cause.isDone, () => Effect.undefined),
    (first) =>
      first === undefined
        ? Stream.empty
        : Stream.concat(Stream.make(first), Stream.fromQueue(sent))
  );

const streamed = (
  answer: (
    send: (encoded: Effect.Effect<Sse.EventEncoded>) => Effect.Effect<void>
  ) => Effect.Effect<void, unknown, unknown>
) =>
  Effect.gen(function* () {
    const sent = yield* Queue.bounded<Sse.EventEncoded, unknown>(1);
    let streaming = false;

    const send = (encoded: Effect.Effect<Sse.EventEncoded>) =>
      Effect.andThen(
        Effect.flatMap(encoded, (event) => Queue.offer(sent, event)),
        Effect.sync(() => {
          streaming = true;
        })
      );

    const endedReportingMidStream = (cause: Cause.Cause<unknown>) => {
      if (Cause.hasDies(cause)) {
        return concealed(cause);
      }

      return streaming
        ? Effect.andThen(ErrorReporter.report(cause), Effect.failCause(cause))
        : Effect.failCause(cause);
    };

    yield* answer(send).pipe(
      Effect.catchCause(endedReportingMidStream),
      Queue.into(sent),
      Effect.forkScoped({ startImmediately: true })
    );

    return yield* gatedOnFirst(sent);
  });

export const acceptsEventStream = (
  request: HttpServerRequest.HttpServerRequest
): boolean =>
  (
    (request.headers["accept"] ?? "").match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/gu) ??
    []
  ).some((range) => {
    const [media, ...parameters] =
      range.match(/(?:[^";]|"(?:[^"\\]|\\.)*")+/gu) ?? [];

    if (media?.trim().toLowerCase() !== "text/event-stream") {
      return false;
    }

    const quality = parameters.find((parameter) =>
      /^\s*q\s*=/iu.test(parameter)
    );

    const weight = quality === undefined ? 1 : Number(quality.split("=")[1]);

    return weight > 0 && weight <= 1;
  });

export const answeringWithProgress = (
  success: Action.Any["success"],
  progress: Codec,
  run: ErasedHandler<unknown>
) => {
  const final = encodedAs("final", success);
  const progressed = encodedAs("progress", progress);

  return (payload: ErasedValue) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      acceptsEventStream(request)
        ? streamed((send) =>
            Effect.flatMap(
              run(payload, { progress: (value) => send(progressed(value)) }),
              (answer) => send(final(answer))
            )
          )
        : run(payload)
    );
};

export const answeringElements = (
  element: Codec,
  progress: Codec | undefined,
  run: ErasedStreamHandler<unknown>
) => {
  const yielded = encodedAs("element", element);
  const progressed = encodedAs("progress", progress ?? Schema.Never);

  return (payload: ErasedValue) =>
    streamed((send) =>
      Stream.runForEach(
        run(payload, { progress: (value) => send(progressed(value)) }),
        (value) => send(yielded(value))
      )
    );
};

const progressedOf = ({ event, data }: Sent): Progressed => {
  if (event === "progress") {
    return Progressed.Progress({ value: data });
  }

  return event === "final"
    ? Progressed.Final({ value: data })
    : Progressed.Element({ value: data });
};

const answeredWithout = new Error(
  "A route of an action declaring progress or answering a stream answered without its event stream"
);

const sentFrom = (answer: ErasedValue): Stream.Stream<Progressed, unknown> =>
  Stream.isStream(answer)
    ? Stream.map(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        answer as Stream.Stream<Sent, unknown>,
        progressedOf
      )
    : Stream.die(answeredWithout);

export const readWithProgress = (
  answer: ErasedValue,
  onProgress: CallOptions<unknown>["onProgress"]
): Effect.Effect<ErasedValue, unknown> =>
  answerFrom(sentFrom(answer), onProgress);

export const readElements = (
  answer: ErasedValue,
  onProgress: CallOptions<unknown>["onProgress"]
): Stream.Stream<ErasedValue, unknown> =>
  elementsFrom(sentFrom(answer), onProgress);
