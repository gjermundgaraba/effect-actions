import { Cause, Duration, Effect, Predicate, Stream } from "effect";
import { HttpClient, HttpClientError } from "effect/http";

import type * as Event from "./Event.js";
import type { Fed } from "./pages.js";
import { readOn } from "./push.js";
import type { Pushed } from "./push.js";

const isTransientDecode = (error: unknown): boolean =>
  HttpClientError.isHttpClientError(error) &&
  error.reason._tag === "DecodeError" &&
  (error.reason.response.status < 300 ||
    HttpClient.isTransientResponse(error.reason.response));

export const isTransient = Predicate.or(
  HttpClient.isTransientError,
  isTransientDecode
);

const silentFor = Duration.seconds(60);

export const failingWhenUnanswered = <A, E, R>(
  request: Effect.Effect<A, E, R>
): Effect.Effect<A, E | Cause.TimeoutError, R> =>
  Effect.timeout(request, silentFor);

const failingWhenSilent = <A, E, R>(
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
  (surface: string, name: string, synchronize?: boolean) =>
  <E, R>(
    sent: Stream.Stream<Pushed, E, R>
  ): Stream.Stream<Fed, E | Cause.TimeoutError | Event.SubscriptionError, R> =>
    sent.pipe(failingWhenSilent, readOn(surface, name, synchronize));
