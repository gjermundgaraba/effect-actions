import {
  Cause,
  Clock,
  Duration,
  Effect,
  Predicate,
  Queue,
  Schedule,
  Schema,
  Stream,
} from "effect";

import { CallbackUrl } from "./callback.js";
import { isUnavailable } from "./errors.js";
import * as Event from "./Event.js";
import { Checked, Gap } from "./occurrence.js";
import { paged } from "./pages.js";
import type { Fed, Page } from "./pages.js";
import { watchParameter } from "./receiving.js";
import type { Delivered, Receiving } from "./receiving.js";
import { makeRecent } from "./recent.js";
import { deliveryUnsupported } from "./subscribe.js";
import type {
  AnyWebhookCancellation,
  AnyWebhookSubscription,
  Subscribed,
} from "./subscribe.js";

export type WebhookRequest = Omit<AnyWebhookSubscription, "input">;

export type Grant = Pick<Subscribed, "refreshBefore" | "cursor" | "truncated">;

export interface WebhookTransport<E, R> {
  readonly receiver: Effect.Effect<Receiving["Service"], never, R>;
  readonly subscribe: (request: WebhookRequest) => Effect.Effect<Grant, E, R>;
  readonly unsubscribe: (
    request: Omit<AnyWebhookCancellation, "input">
  ) => Effect.Effect<void, E, R>;
  readonly read: (body: Delivered) => Effect.Effect<readonly Fed[], E>;
}

export interface Transport<E, R> {
  readonly name: string;
  readonly poll: (
    cursor: string | null,
    watch?: string
  ) => Effect.Effect<Page, E, R>;
  readonly stream: (cursor: string | null) => Stream.Stream<Fed, E, R>;
  readonly webhook?: WebhookTransport<E, R> | undefined;
  readonly transient: (error: E) => boolean;
}

const reconnectDelay = Duration.seconds(1);

const maxReconnectDelay = Duration.seconds(30);

type Reconnection = Pick<Event.WatchOptions, "reconnect" | "onWatch">;

const observe = (
  { onWatch }: Reconnection,
  signal: Parameters<NonNullable<Reconnection["onWatch"]>>[0]
) =>
  onWatch === undefined
    ? Effect.void
    : Effect.ignoreCause(Effect.suspend(() => onWatch(signal)));

const afterFailures = <E>(
  transient: (error: E) => boolean,
  options: Reconnection
) => {
  const { reconnect } = options;

  const backoff = Schedule.min([
    Schedule.exponential(reconnectDelay),
    Schedule.spaced(maxReconnectDelay),
  ]).pipe(
    Schedule.setInputType<E>(),
    Schedule.while(({ input }) => transient(input))
  );

  return (
    reconnect === undefined ? backoff : Schedule.max([backoff, reconnect])
  ).pipe(
    Schedule.tap(({ input, duration }) =>
      Effect.andThen(
        observe(options, "retry"),
        Effect.logWarning(
          `A watch reconnects in ${Duration.format(duration)} after a failure`,
          input
        )
      )
    )
  );
};

const isSubscriptionError: Predicate.Refinement<
  unknown,
  Event.SubscriptionError
> = Schema.is(Event.SubscriptionError);

const pushRefused = Predicate.compose(
  isSubscriptionError,
  ({ reason }) =>
    Predicate.isTagged(reason, "Unsupported") &&
    reason.feature === "deliveryMode" &&
    reason.value === "push"
);

const reconnecting = <E, R>(
  transient: (error: E) => boolean,
  options: Reconnection,
  open: (cursor: string | null) => Stream.Stream<Fed, E, R>,
  cursor: string | null,
  polled?: (cursor: string | null) => Stream.Stream<Fed, E, R>
): Stream.Stream<Fed, E, R> => {
  let at = cursor;

  const once = Stream.suspend(() => open(at)).pipe(
    Stream.tap((fed) =>
      Effect.sync(() => {
        at = fed.cursor ?? at;
      })
    )
  );

  const retryable = Predicate.or(transient, isUnavailable);

  const reopened = once.pipe(
    Stream.repeat(Schedule.spaced(reconnectDelay)),
    Stream.retry(afterFailures(retryable, options)),
    Stream.tapError((error) =>
      options.onWatch !== undefined && retryable(error)
        ? observe(options, "exhausted")
        : Effect.void
    )
  );

  return polled === undefined
    ? reopened
    : reopened.pipe(
        Stream.catchIf(pushRefused, () => Stream.suspend(() => polled(at)))
      );
};

const closeTimeout = Duration.seconds(5);

const closing = <E, R>(closed: Effect.Effect<void, E, R>) =>
  closed.pipe(Effect.timeout(closeTimeout), Effect.ignore({ log: "Debug" }));

export const polling =
  <E, R>(
    { poll }: Pick<Transport<E, R>, "poll">,
    transient: (error: E) => boolean,
    options: Reconnection = {}
  ) =>
  (cursor: string | null): Stream.Stream<Fed, E, R> =>
    Stream.suspend(() => {
      const watch = globalThis.crypto.randomUUID();

      return reconnecting(
        transient,
        options,
        (at) => paged((from) => poll(from, watch), at),
        cursor
      );
    });

const capacity = 16;

const delivered = <E, R>(
  webhook: WebhookTransport<E, R>,
  request: Omit<WebhookRequest, "cursor">,
  received: Queue.Queue<Effect.Effect<readonly Fed[], E>>,
  cursor: string | null
): Stream.Stream<Fed, E, R> => {
  let at = cursor;

  const subscribed = Effect.suspend(() =>
    webhook.subscribe({ ...request, cursor: at })
  ).pipe(
    Effect.tap((grant) =>
      Queue.offer(
        received,
        Effect.succeed([
          grant.truncated
            ? Gap.make({ cursor: grant.cursor })
            : Checked.make({ cursor: grant.cursor }),
        ])
      )
    )
  );

  const refreshed = (
    refreshBefore: string | null
  ): Effect.Effect<never, E, R> =>
    refreshBefore === null
      ? Effect.never
      : Effect.flatMap(Clock.currentTimeMillis, (now) =>
          Effect.andThen(
            Effect.sleep(
              Duration.millis(
                Math.max(0, (Date.parse(refreshBefore) - now) / 2)
              )
            ),
            Effect.flatMap(subscribed, (grant) =>
              refreshed(grant.refreshBefore)
            )
          )
        );

  return Stream.unwrap(
    Effect.gen(function* () {
      const grant = yield* subscribed;

      yield* Effect.forkScoped(
        Effect.catchCause(refreshed(grant.refreshBefore), (cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Queue.offer(received, Effect.failCause(cause))
        )
      );

      return Stream.fromEffectRepeat(Effect.flatten(Queue.take(received))).pipe(
        Stream.flattenIterable,
        Stream.tap((fed) =>
          Effect.sync(() => {
            at = fed.cursor ?? at;
          })
        )
      );
    })
  );
};

export const watching = <E, R, SE = never>(
  transport: Transport<E, R>,
  options: Event.WatchOptions<SE> = {}
): Stream.Stream<
  Event.Received<Event.Any>,
  E | SE | Event.SubscriptionError | Schema.SchemaError,
  R
> => {
  const { cursor: given, mode, resume } = options;
  const { transient } = transport;
  const polled = polling(transport, transient, options);

  const webhooked = (
    { baseUrl, ttl }: Event.WebhookDelivery,
    cursor: string | null
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { webhook } = transport;

        if (webhook === undefined) {
          return yield* deliveryUnsupported(transport.name, "webhook");
        }

        const base = yield* Schema.decodeEffect(CallbackUrl)(baseUrl);
        const receiving = yield* webhook.receiver;

        const received =
          yield* Queue.unbounded<Effect.Effect<readonly Fed[], E>>();

        const { id, secret } = yield* receiving.register(
          (body) =>
            Queue.sizeUnsafe(received) < capacity &&
            Queue.offerUnsafe(received, webhook.read(body))
        );

        const url = new URL(
          `${base.pathname.replace(/\/$/u, "")}${receiving.path}`,
          base
        );

        url.searchParams.set(watchParameter, id);

        const request = {
          delivery: { url, secret },
          ttlMs:
            ttl === undefined
              ? undefined
              : Duration.toMillis(Duration.fromInputUnsafe(ttl)),
        };

        yield* Effect.addFinalizer(() =>
          closing(webhook.unsubscribe({ delivery: { url } }))
        );

        return reconnecting(
          transient,
          options,
          (at) => delivered(webhook, request, received, at),
          cursor
        );
      })
    );

  return Stream.suspend(() => {
    const seen = makeRecent();
    let keptOnNextPull: string | null = null;

    const key = resume?.key ?? transport.name;

    const keep = (cursor: string | null): Effect.Effect<void, SE> =>
      cursor === null || resume === undefined
        ? Effect.void
        : resume.store.set(key, cursor);

    const fresh = (eventId: string) => {
      if (seen.has(eventId)) {
        return false;
      }

      seen.add(eventId);

      return true;
    };

    const handled = Effect.fnUntraced(function* (
      fed: Fed
    ): Effect.fn.Return<ReadonlyArray<Event.Received<Event.Any>>, SE> {
      const isNew = Predicate.isTagged(fed, "Occurrence") && fresh(fed.eventId);

      if (isNew || Predicate.isTagged(fed, "Checked")) {
        yield* observe(options, "progress");
      }

      yield* keep(keptOnNextPull);
      keptOnNextPull = null;

      if (Predicate.isTagged(fed, "Checked")) {
        yield* keep(fed.cursor);

        return [];
      }

      if (Predicate.isTagged(fed, "Gap")) {
        return [fed];
      }

      keptOnNextPull = fed.cursor;

      return isNew ? [fed] : [];
    });

    const start: Effect.Effect<string | null, SE> =
      given !== undefined || resume === undefined
        ? Effect.succeed(given ?? null)
        : Effect.map(resume.store.get(key), (kept) => kept ?? null);

    return Stream.unwrap(
      Effect.map(start, (cursor) => {
        if (Predicate.isTagged(mode, "WebhookDelivery")) {
          return webhooked(mode, cursor);
        }

        if (mode === "poll") {
          return polled(cursor);
        }

        return reconnecting(
          transient,
          options,
          transport.stream,
          cursor,
          mode === "stream" ? undefined : polled
        );
      })
    ).pipe(
      Stream.rechunk(1),
      Stream.mapEffect(handled),
      Stream.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Stream.failCause(cause)
          : Stream.concat(
              Stream.fromEffectDrain(keep(keptOnNextPull)),
              Stream.failCause(cause)
            )
      ),
      Stream.flattenIterable
    );
  });
};

export type WatchArgs<
  E extends Event.Any,
  SE,
  O extends Event.WatchOptions<unknown> = Event.WatchOptions<SE>,
> = {} extends E["input"]["Encoded"]
  ? [input?: E["input"]["Type"], options?: O & Event.WatchOptions<SE>]
  : [input: E["input"]["Type"], options?: O & Event.WatchOptions<SE>];

export type WatchRequirement<O> = O extends { readonly mode?: infer M }
  ? [Extract<M, Event.WebhookDelivery>] extends [never]
    ? never
    : Receiving
  : never;
