import {
  Duration,
  Effect,
  Match,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect";
import type { HttpClientResponse } from "effect/http";
import type { RpcGroup } from "effect/rpc";

import { reasonOf } from "../contract/codes.js";
import { InvalidInput } from "../contract/errors.js";
import type { Refusal } from "../contract/errors.js";
import type * as Event from "../contract/Event.js";
import { defaultNextPoll } from "../contract/feed.js";
import { Checked, Gap, untaggedOccurrenceOf } from "../contract/occurrence.js";
import type { Fed, Page } from "../contract/pages.js";
import { Failed } from "../contract/push.js";
import type { Pushed } from "../contract/push.js";
import { Receiving, webhookFed } from "../contract/receiving.js";
import { isTransientStatus } from "../contract/status.js";
import { WebhookCallback, WebhookTarget } from "../contract/subscribe.js";
import {
  failingWhenUnanswered,
  isTransient,
  receivedFrom,
} from "../contract/transient.js";
import type { Transport, WebhookTransport } from "../contract/watch.js";
import {
  Active,
  codes,
  Failed as FailedNotification,
  Heartbeat,
  Occurred,
  PollEvents,
  SubscribeEvents,
  Terminated,
  UnsubscribeEvents,
  WireError,
} from "./events.js";
import type { Notifications, WireOccurrence } from "./events.js";
import {
  callError,
  exchange,
  framesOf,
  isEventStream,
  McpCallError,
  ProtocolError,
  sent,
} from "./reply.js";
import type { Endpoint } from "./reply.js";

interface Watched<R = unknown> extends Endpoint<R> {
  readonly event: Event.Any;
}

const replyOf = <A, I>(success: Schema.Codec<A, I>) =>
  Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Union([
        Schema.Struct({ result: success }),
        Schema.Struct({ error: WireError }),
      ])
    )
  );

const pollReplyOf = replyOf(PollEvents.successSchema);

const Frame = Schema.Union([
  Schema.Struct({ error: WireError }),
  Schema.Struct({
    method: Schema.String,
    params: Schema.optional(Schema.Json),
  }),
  Schema.Struct({ result: Schema.Unknown }),
]);

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Frame));

type Notified = RpcGroup.Rpcs<typeof Notifications>;

type Reader = (
  params: Schema.Json | undefined
) => Option.Option<Effect.Effect<readonly Pushed[], unknown>>;

const reading = <N extends Notified>(
  rpc: N,
  read: (
    params: N["payloadSchema"]["Type"]
  ) => Effect.Effect<readonly Pushed[], unknown>
): Reader => {
  const decode = Schema.decodeUnknownOption(rpc.payloadSchema);

  return (params) => Option.map(decode(params), read);
};

const subscribeReplyOf = replyOf(SubscribeEvents.successSchema);

const unsubscribeReplyOf = replyOf(UnsubscribeEvents.successSchema);

const encodeCallback = Schema.encodeSync(WebhookCallback);

const encodeTarget = Schema.encodeSync(WebhookTarget);

const transientReason = (reason: McpCallError["reason"]): boolean =>
  Match.value(reason).pipe(
    Match.tag("StatusError", ({ status }) => isTransientStatus(status)),
    Match.tag("ProtocolError", ({ code }) => code === codes.internal),
    Match.orElse(() => false)
  );

const isMcpCallError: Predicate.Refinement<unknown, McpCallError> =
  Schema.is(McpCallError);

const transient = Predicate.or(
  isTransient,
  Predicate.compose(isMcpCallError, ({ reason }) => transientReason(reason))
);

export const transportOf = <R>(
  watched: Watched<R>,
  input: Schema.Json
): Transport<unknown, R | Receiving> => {
  const { name } = watched.event;
  const { event } = watched;
  const untagged = untaggedOccurrenceOf(event);

  const occurrenceOf = (wire: WireOccurrence) =>
    untagged({ ...wire, cursor: wire.cursor ?? null });

  const failed = (
    method: string,
    error: WireError
  ): Event.SubscriptionError | Refusal | InvalidInput | McpCallError =>
    reasonOf(name, error) ??
    (error.code === codes.invalidParams
      ? new InvalidInput({ message: error.message })
      : callError(method, name, new ProtocolError(error)));

  const answered = <A>(
    method: string,
    params: { readonly [key: string]: Schema.Json },
    decodeReply: (
      message: string
    ) => Option.Option<{ readonly result: A } | { readonly error: WireError }>
  ): Effect.Effect<A, unknown, R> =>
    exchange(
      watched,
      method,
      name,
      { arguments: input, ...params },
      decodeReply
    ).pipe(
      Effect.flatMap(({ reply }) =>
        "error" in reply
          ? Effect.fail(failed(method, reply.error))
          : Effect.succeed(reply.result)
      ),
      failingWhenUnanswered
    );

  const poll = (cursor: string | null): Effect.Effect<Page, unknown, R> =>
    Effect.gen(function* () {
      const result = yield* answered("events/poll", { cursor }, pollReplyOf);

      return {
        events: yield* Effect.forEach(result.events, occurrenceOf),
        cursor: result.cursor ?? null,
        truncated: result.truncated === true,
        hasMore: result.hasMore === true,
        nextPoll:
          result.nextPollMs === undefined
            ? defaultNextPoll
            : Duration.millis(result.nextPollMs),
      };
    });

  const readers = new Map<string, Reader>(
    Object.entries({
      [Active._tag]: reading(Active, ({ cursor = null, truncated }) =>
        Effect.succeed([
          truncated === true ? Gap.make({ cursor }) : Checked.make({ cursor }),
        ])
      ),
      [Occurred._tag]: reading(Occurred, (params) =>
        Effect.map(occurrenceOf(params), (occurrence) => [occurrence])
      ),
      [Heartbeat._tag]: reading(Heartbeat, ({ cursor = null }) =>
        Effect.succeed([Checked.make({ cursor })])
      ),
      [FailedNotification._tag]: reading(FailedNotification, () =>
        Effect.succeed([Failed.make({})])
      ),
      [Terminated._tag]: reading(Terminated, ({ error }) =>
        Effect.fail(failed("events/stream", error))
      ),
    } satisfies { readonly [K in Notified["_tag"]]: Reader })
  );

  const framed = (data: string): Effect.Effect<readonly Pushed[], unknown> =>
    Option.match(decodeFrame(data), {
      onNone: () => Effect.succeed([]),
      onSome: (frame) => {
        if ("error" in frame) {
          return Effect.fail(failed("events/stream", frame.error));
        }

        if (!("method" in frame)) {
          return Effect.succeed([]);
        }

        const reader = readers.get(frame.method);

        if (reader === undefined) {
          return Effect.succeed([]);
        }

        return Option.getOrElse(reader(frame.params), () =>
          Effect.as(
            Effect.logWarning(
              `MCP event "${name}" sent a frame that does not decode: ${data}`
            ),
            []
          )
        );
      },
    });

  const read = (response: HttpClientResponse.HttpClientResponse) =>
    framesOf("events/stream", name, response).pipe(
      Stream.mapEffect(framed),
      Stream.flattenIterable
    );

  const stream = (cursor: string | null): Stream.Stream<Fed, unknown, R> =>
    Stream.unwrap(
      Effect.map(
        failingWhenUnanswered(
          sent(watched, "events/stream", name, { arguments: input, cursor })
        ),
        (response) =>
          isEventStream(response)
            ? read(response)
            : Stream.fromIterableEffect(
                failingWhenUnanswered(Effect.flatMap(response.text, framed))
              )
      )
    ).pipe(receivedFrom("MCP", name));

  const webhook: WebhookTransport<unknown, R | Receiving> = {
    receiver: Effect.service(Receiving),
    subscribe: ({ delivery, cursor, ttlMs }) =>
      answered(
        "events/subscribe",
        {
          delivery: { mode: "webhook", ...encodeCallback(delivery) },
          cursor,
          ...(ttlMs === undefined ? {} : { ttlMs }),
        },
        subscribeReplyOf
      ),
    unsubscribe: ({ delivery }) =>
      Effect.asVoid(
        answered(
          "events/unsubscribe",
          { delivery: encodeTarget(delivery) },
          unsubscribeReplyOf
        )
      ),
    read: webhookFed(event),
  };

  return { name, poll, stream, webhook, transient };
};
