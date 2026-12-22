import {
  Cause,
  Duration,
  Effect,
  ErrorReporter,
  Queue,
  Schema,
  Stream,
} from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiSchema } from "effect/http-api";

import type * as Action from "../contract/Action.js";
import type { Codec, ErasedValue } from "../contract/codec.js";
import type {
  ErasedHandler,
  ErasedStreamHandler,
} from "../contract/dispatch.js";
import { answerFrom, elementsFrom, Progressed } from "../contract/progress.js";
import type { CallOptions, Reporting } from "../contract/progress.js";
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

export const progressEventsOf = (
  progress: Codec,
  success: Action.Any["success"]
) => Schema.Union([eventOf("progress", progress), eventOf("final", success)]);

export const elementEventsOf = (element: Codec, progress: Codec | undefined) =>
  Schema.Union(
    progress === undefined
      ? [eventOf("element", element)]
      : [eventOf("element", element), eventOf("progress", progress)]
  );

export const EncodedEvent = Schema.Struct({
  event: Schema.String,
  data: Schema.String,
});

type EncodedEvent = typeof EncodedEvent.Type;

export const eventStreamOf = (
  events:
    | typeof EncodedEvent
    | ReturnType<typeof progressEventsOf>
    | ReturnType<typeof elementEventsOf>,
  errors: readonly Schema.Top[]
) =>
  HttpApiSchema.StreamSse({
    events,
    error: Schema.Union(errors),
    keepAlive: keepAliveEvery,
  });

type Encoded = (value: ErasedValue) => Effect.Effect<EncodedEvent>;

const encodedAs = (event: Sent["event"], schema: Codec): Encoded => {
  const encode = Schema.encodeUnknownEffect(jsonOf(schema));

  return (value) =>
    Effect.map(Effect.orDie(encode(value)), (data) => ({ event, data }));
};

const gatedOnFirst = (sent: Queue.Queue<EncodedEvent, unknown>) =>
  Effect.map(
    Effect.catchIf(Queue.take(sent), Cause.isDone, () => Effect.undefined),
    (first) =>
      first === undefined
        ? Stream.empty
        : Stream.concat(Stream.make(first), Stream.fromQueue(sent))
  );

const streamed = (
  progressed: Encoded,
  answer: (
    reporting: Reporting,
    send: (encoded: Effect.Effect<EncodedEvent>) => Effect.Effect<void>
  ) => Effect.Effect<void, unknown, unknown>
) =>
  Effect.gen(function* () {
    const sent = yield* Queue.bounded<EncodedEvent, unknown>(1);
    let streaming = false;

    const send = (encoded: Effect.Effect<EncodedEvent>) =>
      Effect.andThen(
        Effect.flatMap(encoded, (event) => Queue.offer(sent, event)),
        Effect.sync(() => {
          streaming = true;
        })
      );

    const reporting: Reporting = {
      progress: (value) =>
        send(progressed(value)).pipe(
          Effect.catchCause(concealed),
          Effect.catchCause((cause) =>
            Effect.andThen(Queue.failCause(sent, cause), Effect.never)
          )
        ),
    };

    const endedReportingMidStream = (cause: Cause.Cause<unknown>) => {
      if (Cause.hasDies(cause)) {
        return concealed(cause);
      }

      return streaming
        ? Effect.andThen(ErrorReporter.report(cause), Effect.failCause(cause))
        : Effect.failCause(cause);
    };

    yield* answer(reporting, send).pipe(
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
        ? streamed(progressed, (reporting, send) =>
            Effect.flatMap(run(payload, reporting), (value) =>
              send(final(value))
            )
          )
        : run(payload)
    );
};

export const answeringElements = (
  element: Codec,
  progress: Codec,
  run: ErasedStreamHandler<unknown>
) => {
  const yielded = encodedAs("element", element);
  const progressed = encodedAs("progress", progress);

  return (payload: ErasedValue) =>
    streamed(progressed, (reporting, send) =>
      Stream.runForEach(run(payload, reporting), (value) =>
        send(yielded(value))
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
