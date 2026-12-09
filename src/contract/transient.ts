import { Cause, Duration, Effect, Predicate, Stream } from "effect";
import { HttpClient, HttpClientError } from "effect/http";

import type { Fed } from "./pages.js";
import { readOn } from "./push.js";
import type { Pushed } from "./push.js";
import { isTransientStatus } from "./status.js";

export const answeredStatus = (
  error: HttpClientError.HttpClientError
): number | undefined => error.response?.status;

const isTransientDecode = (
  reason: HttpClientError.HttpClientError["reason"]
): boolean =>
  reason._tag === "DecodeError" &&
  (reason.response.status < 300 || isTransientStatus(reason.response.status));

export const isTransientReason = (
  reason: HttpClientError.HttpClientError["reason"]
): boolean =>
  isTransientDecode(reason) ||
  HttpClient.isTransientError(new HttpClientError.HttpClientError({ reason }));

export const isTransient = Predicate.or(
  HttpClient.isTransientError,
  Predicate.compose(HttpClientError.isHttpClientError, ({ reason }) =>
    isTransientDecode(reason)
  )
);

const silentFor = Duration.seconds(60);

export const failingWhenUnanswered = <A, E, R>(
  request: Effect.Effect<A, E, R>
): Effect.Effect<A, E | Cause.TimeoutError, R> =>
  Effect.timeout(request, silentFor);

export const failingWhenSilent = <A, E, R>(
  stream: Stream.Stream<A, E, R>
): Stream.Stream<A, E | Cause.TimeoutError, R> =>
  stream.pipe(
    Stream.timeoutOrElse({
      duration: silentFor,
      orElse: () =>
        Stream.fail(new Cause.TimeoutError("The event stream went silent")),
    })
  );

export const receivedFrom =
  (surface: string, name: string) =>
  <E, R>(
    sent: Stream.Stream<Pushed, E, R>
  ): Stream.Stream<Fed, E | Cause.TimeoutError, R> =>
    sent.pipe(failingWhenSilent, readOn(surface, name));
