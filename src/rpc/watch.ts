import { Cause, Effect, Match, Predicate, Stream } from "effect";
import { HttpClientError } from "effect/http";
import { RpcClientError } from "effect/rpc";

import * as Event from "../contract/Event.js";
import { readOn } from "../contract/push.js";
import type { Pushed } from "../contract/push.js";
import { deliveryUnsupported } from "../contract/subscribe.js";
import { isTransient, receivedFrom } from "../contract/transient.js";
import type { Transport } from "../contract/watch.js";

type StreamMethod = (cursor: string | null) => Stream.Stream<Pushed, unknown>;

const isRpcClientError = (
  error: unknown
): error is RpcClientError.RpcClientError =>
  error instanceof RpcClientError.RpcClientError;

const isAnsweredReason = (
  cause: unknown
): cause is
  | HttpClientError.TransportError
  | HttpClientError.StatusCodeError
  | HttpClientError.DecodeError =>
  cause instanceof HttpClientError.TransportError ||
  cause instanceof HttpClientError.StatusCodeError ||
  cause instanceof HttpClientError.DecodeError;

const cutResponses = [
  "HTTP response ended before RPC request completed",
  "Received empty HTTP response",
];

export const isApplicationCode = (code: number) => code >= 4000 && code <= 4999;

export const isRpcTransient = Predicate.or(
  Cause.isTimeoutError,
  (error) =>
    isRpcClientError(error) &&
    Match.value(error.reason).pipe(
      Match.tag(
        "SocketReadError",
        "SocketWriteError",
        "SocketOpenError",
        () => true
      ),
      Match.tag("SocketCloseError", ({ code }) => !isApplicationCode(code)),
      Match.tag(
        "HttpError",
        ({ cause }) =>
          isAnsweredReason(cause) &&
          isTransient(new HttpClientError.HttpClientError({ reason: cause }))
      ),
      Match.tag("RpcClientDefect", ({ message }) =>
        cutResponses.some((fragment) => message.includes(fragment))
      ),
      Match.orElse(() => false)
    )
);

export const isUnknownTag = (tag: string) => {
  const message = `Unknown request tag: ${tag}`;

  return (cause: Cause.Cause<unknown>): boolean =>
    cause.reasons.some(
      (reason) =>
        Cause.isDieReason(reason) &&
        (Predicate.hasProperty(reason.defect, "message")
          ? reason.defect.message === message
          : reason.defect === message)
    );
};

export const streamingOf = (
  event: Event.Any,
  stream: StreamMethod,
  silenceEnds: boolean
): Transport<unknown, never>["stream"] => {
  const unserved = Stream.fail(deliveryUnsupported(event.name, "push"));

  const unknownTag = isUnknownTag(event.name);

  return (cursor) =>
    stream(cursor).pipe(
      Stream.catchCauseIf(unknownTag, () => unserved),
      silenceEnds ? receivedFrom("RPC", event.name) : readOn("RPC", event.name)
    );
};

export const polledTransportOf = (
  event: Event.Any,
  { poll }: Pick<Transport<unknown, never>, "poll">,
  transient: (error: unknown) => boolean,
  unserved: (cause: Cause.Cause<unknown>) => boolean
): Transport<unknown, never> => ({
  name: event.name,
  poll: (cursor, watch) =>
    poll(cursor, watch).pipe(
      Effect.catchCauseIf(unserved, () =>
        Effect.fail(
          Event.SubscriptionError.of(event.name, new Event.NotServed())
        )
      )
    ),
  stream: () => Stream.fail(deliveryUnsupported(event.name, "push")),
  transient,
});
