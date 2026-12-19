import { Clock, Data, Duration, Effect, Option, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import type * as Event from "../contract/Event.js";
import { standardWebhooksSignature } from "./signing.js";
import type { Envelope } from "./signing.js";

export class AttemptFailed extends Data.TaggedError("AttemptFailed")<{
  readonly category: Event.CallbackCategory;
  readonly final: boolean;
}> {}

export interface Posting extends Envelope {
  readonly url: URL;
  readonly subscriptionId: string;
  readonly keys: readonly Uint8Array[];
}

const timeout = Duration.seconds(5);

const statusCategory = (status: number): Event.CallbackCategory =>
  status >= 500 ? "http_5xx" : "http_4xx";

const outbound = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(
    Effect.serviceOption(FetchHttpClient.RequestInit),
    (maybeRequestInit) =>
      effect.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          ...Option.getOrUndefined(maybeRequestInit),
          redirect: "manual",
        }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false)
      )
  );

const sent = <A, E>(
  { url, subscriptionId, webhookId, body, keys }: Posting,
  delivering: HttpClient.HttpClient.With<E>,
  answer: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A>
): Effect.Effect<A, AttemptFailed> =>
  Effect.gen(function* () {
    const unreached = new AttemptFailed({
      category: "connection_refused",
      final: false,
    });

    const timestamp = Math.floor((yield* Clock.currentTimeMillis) / 1000);

    const signed = yield* standardWebhooksSignature(keys, {
      webhookId,
      timestamp,
      body,
    });

    const client = HttpClient.withScope(delivering);

    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders({
        "webhook-id": webhookId,
        "webhook-timestamp": globalThis.String(timestamp),
        "webhook-signature": signed,
        "x-mcp-subscription-id": subscriptionId,
      }),
      HttpClientRequest.bodyText(body, "application/json")
    );

    const answered = client.execute(request).pipe(
      Effect.mapError(() => unreached),
      Effect.flatMap((response): Effect.Effect<A, AttemptFailed> =>
        response.status >= 200 && response.status < 300
          ? answer(response)
          : Effect.fail(
              new AttemptFailed({
                category: statusCategory(response.status),
                final: response.status === 410 || response.status === 413,
              })
            )
      )
    );

    return yield* outbound(answered).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(new AttemptFailed({ category: "timeout", final: false })),
      }),
      Effect.scoped
    );
  });

export const attempt = <E>(
  posting: Posting,
  client: HttpClient.HttpClient.With<E>
): Effect.Effect<void, AttemptFailed> =>
  sent(posting, client, () => Effect.void);

const Challenged = Schema.fromJsonString(
  Schema.Struct({ challenge: Schema.String })
);

const challengeAnswerByteLimit = 4096;

export const challenged = <E>(
  posting: Posting,
  client: HttpClient.HttpClient.With<E>
): Effect.Effect<string | undefined, AttemptFailed> =>
  sent(posting, client, (response) =>
    response.stream.pipe(
      Stream.limitBytes<unknown, never>(challengeAnswerByteLimit, () =>
        Stream.fail(undefined)
      ),
      Stream.decodeText,
      Stream.mkString,
      Effect.flatMap(Schema.decodeEffect(Challenged)),
      Effect.map(({ challenge }) => challenge),
      Effect.orElseSucceed(() => undefined)
    )
  );
