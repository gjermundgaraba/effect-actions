import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Match,
  Option,
  RcMap,
  Schedule,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { HttpClient, HttpRouter, HttpServerRequest } from "effect/http";
import type { Dns } from "effect/net";

import type { SigningSecret } from "../contract/callback.js";
import type { Keyed } from "../contract/caller.js";
import { canonicalInput } from "../contract/canonical.js";
import { sentError } from "../contract/codes.js";
import * as Event from "../contract/Event.js";
import { encodeUntaggedOf } from "../contract/occurrence.js";
import { pushed, refusalIn } from "../contract/push.js";
import type { Pushed } from "../contract/push.js";
import { reported } from "../contract/reported.js";
import type { Subscribed } from "../contract/subscribe.js";
import type {
  Subscribing,
  Subscription,
  WebhookFeed,
  Webhooks,
} from "../contract/webhooks.js";
import { checkedHost } from "./address.js";
import { attempt, challenged } from "./attempt.js";
import { delivering, healthTransition, iso, statusOf } from "./health.js";
import type { Health, HealthEvent } from "./health.js";
import { randomToken, subscriptionId } from "./signing.js";
import type { Storage, Stored } from "./stored.js";

export interface Policy {
  readonly maxTtl: Duration.Duration;
  readonly allowedCallbacks: readonly URL[];
  readonly retryFor: Duration.Duration;
  readonly storage: Storage | undefined;
  readonly dns: Dns.Dns["Service"] | undefined;
  readonly waitUntil: (at: number) => Effect.Effect<void>;
  readonly expiry: (at: number) => Effect.Effect<void>;
}

const minTtl = Duration.minutes(1);

const rotationGrace = Duration.minutes(5);

const maxBody = 256 * 1024;

const encoder = new TextEncoder();

const terminatedEnvelopeRetries = Schedule.exponential(
  Duration.seconds(1)
).pipe(Schedule.upTo({ times: 3 }));

interface Held {
  readonly id: string;
  readonly url: URL;
  readonly feed: WebhookFeed;
  readonly principal: string;
  kept: Pick<Stored, "input" | "identity"> | undefined;
  secret: SigningSecret;
  previous: { readonly key: Uint8Array; readonly until: number } | undefined;
  context: Context.Context<unknown>;
  expiresAt: number;
  health: Health;
  watermark: string | null;
}

type Granted = Pick<Held, "secret" | "context" | "kept" | "expiresAt">;

interface Confirmed {
  readonly cursor: string | null;
  readonly truncated: boolean;
}

interface ServedFeed {
  readonly event: Event.Any;
  readonly schema: Keyed["schema"];
}

const grantOf = (ttlMs: number | null | undefined, policy: Policy) =>
  Duration.clamp(
    ttlMs === null || ttlMs === undefined
      ? policy.maxTtl
      : Duration.millis(ttlMs),
    {
      minimum: minTtl,
      maximum: policy.maxTtl,
    }
  );

const trusted = (url: URL, prefixes: readonly URL[]) =>
  prefixes.some(
    ({ origin, pathname }) =>
      url.origin === origin &&
      (url.pathname === pathname ||
        url.pathname.startsWith(
          pathname.endsWith("/") ? pathname : `${pathname}/`
        ))
  );

const snapshotOf = Context.omit(
  Scope.Scope,
  HttpServerRequest.HttpServerRequest,
  HttpServerRequest.ParsedSearchParams,
  HttpRouter.RouteContext
);

const unencoded = Effect.die(
  new Error(
    "A webhook subscriber's identity did not encode by its authentication's schema (give Authentication.make a schema that encodes every identity its verifier provides)"
  )
);

const failedCallback = (feed: WebhookFeed, category: Event.CallbackCategory) =>
  Event.SubscriptionError.of(
    feed.event.name,
    new Event.CallbackFailed({ category })
  );

const idOf = ({ feed, principal, input, delivery: { url } }: Subscription) =>
  Effect.flatMap(canonicalInput(feed.event.input, input), (encoded) =>
    subscriptionId(
      `${principal}\u0000${url.href}\u0000${feed.event.name}\u0000${encoded}`
    )
  );

const verifiedKey = ({ principal, url }: Pick<Held, "principal" | "url">) =>
  `${principal}\u0000${url.href}`;

const named = (feeds: readonly WebhookFeed[]) =>
  feeds.map(({ event }) => `"${event.name}"`).join(", ");

const asSubscriber = <A, E>(
  subscription: Held,
  effect: Effect.Effect<A, E, unknown>
) =>
  Effect.updateContext<A, E, unknown, never>(
    effect,
    () => subscription.context
  );

const unexpired = (subscription: Held) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now < subscription.expiresAt ? Effect.void : Effect.interrupt
  );

const encodeKept = (storage: Storage | undefined, subscribing: Subscribing) =>
  Effect.gen(function* () {
    const { feed, input } = subscribing;
    const { schema } = feed.keyed;

    if (storage === undefined || schema === undefined) {
      return undefined;
    }

    const identity = yield* Effect.service(feed.event.caller);

    return {
      input: yield* Effect.orDie(
        Schema.encodeUnknownEffect(Schema.toCodecJson(feed.event.input))(input)
      ),
      identity: yield* Effect.catch(
        Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(identity),
        () => unencoded
      ),
    };
  });

const checkFeeds = (
  feeds: readonly WebhookFeed[],
  served: ReadonlyMap<string, ServedFeed>,
  storage: Storage | undefined
) => {
  const namesake = feeds.filter(
    ({ event }) =>
      served.has(event.name) && served.get(event.name)?.event !== event
  );

  if (namesake.length > 0) {
    return Effect.die(
      new Error(
        `Webhook.layer serves ${named(namesake)} for two event types of that name (give each event type a name of its own, or each surface its own Webhook.layer)`
      )
    );
  }

  if (storage === undefined) {
    return Effect.void;
  }

  const unkept = feeds.filter(({ keyed }) => keyed.schema === undefined);

  if (unkept.length > 0) {
    return Effect.die(
      new Error(
        `Webhook.layer persists webhook subscriptions, but the authentication of ${named(unkept)} has no schema to keep a subscriber's identity by (give its Authentication.make a schema)`
      )
    );
  }

  const twice = feeds.filter(
    ({ event, keyed }) =>
      served.has(event.name) && served.get(event.name)?.schema !== keyed.schema
  );

  if (twice.length > 0) {
    return Effect.die(
      new Error(
        `Webhook.layer persists webhook subscriptions, but ${named(twice)} is served by two authentications with different schemas (serve each event with one authentication, or give them one schema)`
      )
    );
  }

  return Effect.void;
};

interface Registry {
  readonly held: Map<string, Held>;
  readonly served: Map<string, ServedFeed>;
  readonly verified: Map<string, number>;
  readonly kept: (subscription: Held) => Effect.Effect<void>;
  readonly dropped: (id: string) => Effect.Effect<void>;
  readonly ended: (subscription: Held) => Effect.Effect<void>;
  readonly finished: (subscription: Held) => Effect.Effect<void>;
  readonly live: (id: string, now: number) => Held | undefined;
  readonly locked: (
    id: string
  ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly remembered: (subscription: Held, now: number) => Effect.Effect<void>;
  readonly swapHeldWorker: (
    id: string,
    next: Held | undefined,
    worker: Effect.Effect<void, unknown>
  ) => Effect.Effect<void>;
}

const dropFrom = (storage: Storage | undefined) => (id: string) =>
  Effect.sync(() => storage?.mark(id, undefined));

const makeRegistry = (
  storage: Storage | undefined
): Effect.Effect<Registry, never, Scope.Scope> =>
  Effect.gen(function* () {
    const workers = yield* FiberMap.make<string>();
    const held = new Map<string, Held>();
    const served = new Map<string, ServedFeed>();
    const verified = new Map<string, number>();

    const locks = yield* RcMap.make({
      lookup: (_id: string) => Semaphore.make(1),
    });

    const holds = (subscription: Held) =>
      held.get(subscription.id) === subscription;

    const kept = (subscription: Held) =>
      Effect.sync(() => {
        if (
          storage !== undefined &&
          subscription.kept !== undefined &&
          holds(subscription)
        ) {
          storage.mark(subscription.id, {
            ...subscription.kept,
            url: subscription.url,
            event: subscription.feed.event.name,
            secret: subscription.secret,
            expiresAt: subscription.expiresAt,
            watermark: subscription.watermark,
            health: subscription.health,
          });
        }
      });

    const dropped = dropFrom(storage);

    const ended = (subscription: Held) =>
      Effect.sync(() => {
        if (holds(subscription)) {
          held.delete(subscription.id);
        }
      });

    const finished = (subscription: Held) =>
      Effect.suspend(() =>
        holds(subscription)
          ? Effect.andThen(ended(subscription), dropped(subscription.id))
          : Effect.void
      );

    const live = (id: string, now: number) => {
      const subscription = held.get(id);

      return subscription !== undefined && now < subscription.expiresAt
        ? subscription
        : undefined;
    };

    const locked =
      (id: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.scoped(
          Effect.flatMap(RcMap.get(locks, id), (lock) =>
            lock.withPermits(1)(effect)
          )
        );

    const remembered = (subscription: Held, now: number) =>
      Effect.sync(() => {
        for (const [each, expiry] of verified) {
          if (expiry <= now) {
            verified.delete(each);
          }
        }

        const key = verifiedKey(subscription);

        verified.set(
          key,
          Math.max(subscription.expiresAt, verified.get(key) ?? 0)
        );
      });

    const swapHeldWorker = (
      id: string,
      next: Held | undefined,
      worker: Effect.Effect<void, unknown>
    ) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const previous = yield* FiberMap.get(workers, id);

          if (next === undefined) {
            held.delete(id);
          } else {
            held.set(id, next);
          }

          yield* FiberMap.run(
            workers,
            id,
            Option.match(previous, {
              onNone: () => worker,
              onSome: (fiber) => Effect.andThen(Fiber.await(fiber), worker),
            })
          );
        })
      );

    return {
      held,
      served,
      verified,
      kept,
      dropped,
      ended,
      finished,
      live,
      locked,
      remembered,
      swapHeldWorker,
    };
  });

interface Delivery {
  readonly transition: (health: Health, event: HealthEvent) => Health;
  readonly verify: (
    subscription: Held,
    now: number
  ) => Effect.Effect<void, Event.SubscriptionError>;
  readonly terminated: (
    subscription: Held,
    cause: Cause.Cause<unknown>
  ) => Effect.Effect<void>;
  readonly workerOf: (
    subscription: Held,
    input: Event.Any["input"]["Type"],
    cursor: string | null,
    confirmation?: Deferred.Deferred<Confirmed, unknown>
  ) => Effect.Effect<void>;
}

const makeDelivery = (
  policy: Policy,
  built: Context.Context<HttpClient.HttpClient>,
  rawClient: HttpClient.HttpClient,
  registry: Registry
): Delivery => {
  const client = HttpClient.mapRequestEffect(rawClient, (request) => {
    const url = new URL(request.url);

    return trusted(url, policy.allowedCallbacks)
      ? Effect.succeed(request)
      : Effect.as(checkedHost(url, policy.dns), request);
  });

  const transition = healthTransition(Duration.toMillis(policy.retryFor));

  const transitioned = (subscription: Held, event: HealthEvent) =>
    Effect.suspend(() => {
      const next = transition(subscription.health, event);

      if (next === subscription.health) {
        return Effect.void;
      }

      subscription.health = next;

      return registry.kept(subscription);
    });

  const post = (subscription: Held, webhookId: string, body: string) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.provideContext(
        attempt(
          {
            url: subscription.url,
            subscriptionId: subscription.id,
            webhookId,
            body,
            keys:
              subscription.previous !== undefined &&
              now < subscription.previous.until
                ? [subscription.secret.key, subscription.previous.key]
                : [subscription.secret.key],
          },
          client
        ),
        built
      )
    );

  const retried = ({ health }: Held) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      health._tag === "Failing" && now < health.retryAt
        ? policy.waitUntil(health.retryAt)
        : Effect.void
    );

  const attempted = (
    subscription: Held,
    webhookId: string,
    body: string
  ): Effect.Effect<boolean> =>
    retried(subscription).pipe(
      Effect.andThen(unexpired(subscription)),
      Effect.andThen(post(subscription, webhookId, body)),
      Effect.as(true),
      Effect.catch(({ category, final }) =>
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;

          yield* transitioned(subscription, {
            _tag: "AttemptFailed",
            category,
            final,
            at,
          });

          return subscription.health._tag === "Failing"
            ? yield* attempted(subscription, webhookId, body)
            : false;
        })
      )
    );

  const delivered = (subscription: Held, webhookId: string, body: string) =>
    Effect.flatMap(attempted(subscription, webhookId, body), (accepted) => {
      if (accepted) {
        return Effect.as(
          Effect.flatMap(Clock.currentTimeMillis, (at) =>
            transitioned(subscription, { _tag: "Delivered", at })
          ),
          true
        );
      }

      return subscription.health._tag === "Suspended"
        ? Effect.never
        : Effect.succeed(false);
    });

  const gapped = (subscription: Held, cursor: string | null) =>
    Effect.flatMap(randomToken, (token) =>
      delivered(
        subscription,
        `msg_gap_${token}`,
        JSON.stringify({ type: "gap", cursor })
      )
    );

  const deliverTo = (
    subscription: Held,
    confirmation: Deferred.Deferred<Confirmed, unknown> | undefined
  ) => {
    const encode = encodeUntaggedOf(subscription.feed.event);

    const moved = (cursor: string | null) =>
      cursor === null || cursor === subscription.watermark
        ? Effect.void
        : Effect.andThen(
            Effect.sync(() => {
              subscription.watermark = cursor;
            }),
            registry.kept(subscription)
          );

    const confirmed = (
      pending: Deferred.Deferred<Confirmed, unknown>,
      cursor: string | null,
      truncated: boolean
    ) =>
      Effect.andThen(
        moved(cursor),
        Deferred.succeed(pending, { cursor, truncated })
      );

    const skipped = (cursor: string | null) =>
      Effect.andThen(gapped(subscription, cursor), moved(cursor));

    return (sent: Pushed): Effect.Effect<void, unknown> =>
      Match.valueTags(sent, {
        Checked: ({ cursor }) =>
          confirmation === undefined || Deferred.isDoneUnsafe(confirmation)
            ? moved(cursor)
            : confirmed(confirmation, cursor, false),
        Gap: ({ cursor }) =>
          confirmation === undefined || Deferred.isDoneUnsafe(confirmation)
            ? skipped(cursor)
            : confirmed(confirmation, cursor, true),
        Occurrence: (occurrence) =>
          Effect.gen(function* () {
            const body = yield* asSubscriber(
              subscription,
              subscription.feed.admit
            ).pipe(
              Effect.andThen(Effect.map(encode(occurrence), JSON.stringify))
            );

            if (encoder.encode(body).length > maxBody) {
              yield* Effect.logWarning(
                `Webhook delivery of ${occurrence.eventId} abandoned: its body is over 256 KiB`
              );

              return yield* skipped(occurrence.cursor);
            }

            if (yield* delivered(subscription, occurrence.eventId, body)) {
              return yield* moved(occurrence.cursor);
            }

            return yield* skipped(occurrence.cursor);
          }),
        Failed: () => Effect.void,
      });
  };

  const terminated = (subscription: Held, cause: Cause.Cause<unknown>) => {
    const refusal = refusalIn(cause);

    if (refusal === undefined) {
      return Cause.hasInterruptsOnly(cause) ? Effect.void : reported(cause);
    }

    return Effect.flatMap(randomToken, (token) =>
      post(
        subscription,
        `msg_terminated_${token}`,
        JSON.stringify({ type: "terminated", error: sentError(refusal) })
      ).pipe(
        Effect.retry({
          schedule: terminatedEnvelopeRetries,
          while: (failure) => !failure.final,
        }),
        Effect.catchIf(
          (failure) => failure.final,
          () => Effect.void
        ),
        Effect.ignore({
          log: "Warn",
          message: `Webhook subscription ${subscription.id} ended without its terminated notice delivered`,
        })
      )
    );
  };

  const workerOf = (
    subscription: Held,
    input: Event.Any["input"]["Type"],
    cursor: string | null,
    confirmation?: Deferred.Deferred<Confirmed, unknown>
  ) =>
    Effect.raceFirst(
      pushed(
        (from) =>
          Stream.unwrap(
            Effect.map(subscription.feed.open(input), (opened) =>
              opened.stream(from)
            )
          ),
        cursor,
        deliverTo(subscription, confirmation),
        {
          positions: "watermark",
          resumesUnconfirmed:
            confirmation === undefined || Deferred.isDoneUnsafe(confirmation),
        }
      ),
      policy.expiry(subscription.expiresAt)
    ).pipe(
      Effect.exit,
      Effect.tap(() => registry.finished(subscription)),
      Effect.flatMap((exit) => {
        if (confirmation === undefined || Deferred.isDoneUnsafe(confirmation)) {
          return Exit.isFailure(exit)
            ? terminated(subscription, exit.cause)
            : Effect.void;
        }

        return Exit.isFailure(exit)
          ? Deferred.failCause(confirmation, exit.cause)
          : Deferred.succeed(confirmation, { cursor, truncated: false });
      }),
      Effect.onInterrupt(() =>
        confirmation === undefined
          ? registry.ended(subscription)
          : Effect.andThen(
              registry.ended(subscription),
              Deferred.interrupt(confirmation)
            )
      ),
      (worker) => asSubscriber(subscription, worker)
    );

  const verify = (subscription: Held, now: number) => {
    const { url, id, secret, feed } = subscription;

    if (
      (registry.verified.get(verifiedKey(subscription)) ?? 0) > now ||
      trusted(url, policy.allowedCallbacks)
    ) {
      return Effect.void;
    }

    return Effect.gen(function* () {
      const challenge = yield* randomToken;

      const echoed = yield* Effect.provideContext(
        challenged(
          {
            url,
            subscriptionId: id,
            webhookId: `msg_verification_${yield* randomToken}`,
            body: JSON.stringify({ type: "verification", challenge }),
            keys: [secret.key],
          },
          client
        ),
        built
      ).pipe(Effect.mapError(({ category }) => failedCallback(feed, category)));

      if (echoed !== challenge) {
        return yield* failedCallback(feed, "challenge_failed");
      }
    });
  };

  return { transition, verify, terminated, workerOf };
};

const restoredFrom = (
  policy: Policy,
  built: Context.Context<HttpClient.HttpClient>,
  registry: Registry,
  delivery: Delivery,
  store: Storage,
  feeds: readonly WebhookFeed[],
  id: string
) =>
  Effect.gen(function* () {
    const record = Option.getOrUndefined(yield* store.get(id));

    if (record === undefined) {
      return yield* registry.dropped(id);
    }

    const feed = feeds.find(({ event }) => event.name === record.event);
    const schema = feed?.keyed.schema;

    if (feed === undefined || schema === undefined) {
      return;
    }

    const { expiresAt, url, secret } = record;

    if (expiresAt <= (yield* Clock.currentTimeMillis)) {
      return yield* registry.dropped(id);
    }

    const input = yield* Schema.decodeEffect(
      Schema.toCodecJson(feed.event.input)
    )(record.input);

    const identity = yield* Schema.decodeEffect(Schema.toCodecJson(schema))(
      record.identity
    );

    const subscription: Held = {
      id,
      url,
      feed,
      principal: feed.keyed.principal(identity),
      kept: { input: record.input, identity: record.identity },
      secret,
      previous: undefined,
      context: Context.add(
        Context.merge(built, snapshotOf(yield* Effect.context<unknown>())),
        feed.event.caller,
        identity
      ),
      expiresAt,
      health: record.health,
      watermark: record.watermark,
    };

    yield* registry.swapHeldWorker(
      id,
      subscription,
      record.health._tag === "Suspended"
        ? Effect.andThen(
            policy.expiry(subscription.expiresAt),
            registry.finished(subscription)
          )
        : delivery.workerOf(subscription, input, record.watermark)
    );
  }).pipe(Effect.catchCause(reported));

export const makeWebhooks = (
  policy: Policy
): Effect.Effect<
  Webhooks["Service"],
  never,
  Scope.Scope | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const built = yield* Effect.context<HttpClient.HttpClient>();
    const rawClient = yield* HttpClient.HttpClient;
    const { storage } = policy;
    const registry = yield* makeRegistry(storage);
    const delivery = makeDelivery(policy, built, rawClient, registry);

    const refreshed = (
      subscription: Held,
      granted: Granted,
      input: Event.Any["input"]["Type"],
      now: number
    ) =>
      Effect.gen(function* () {
        const { health: before, watermark } = subscription;

        const renewed: Held = {
          ...subscription,
          ...granted,
          ...(granted.secret.text === subscription.secret.text
            ? {}
            : {
                previous: {
                  key: subscription.secret.key,
                  until: now + Duration.toMillis(rotationGrace),
                },
              }),
          health: delivery.transition(before, { _tag: "Refreshed" }),
        };

        yield* registry.swapHeldWorker(
          renewed.id,
          renewed,
          delivery.workerOf(renewed, input, watermark)
        );
        yield* registry.remembered(renewed, now);
        yield* registry.kept(renewed);

        return {
          id: renewed.id,
          refreshBefore: iso(renewed.expiresAt),
          cursor: watermark,
          truncated: false,
          deliveryStatus: statusOf(before),
        };
      });

    const serve = (feeds: readonly WebhookFeed[]) =>
      Effect.gen(function* () {
        yield* checkFeeds(feeds, registry.served, storage);

        for (const { event, keyed } of feeds) {
          registry.served.set(event.name, { event, schema: keyed.schema });
        }

        if (storage === undefined) {
          return;
        }

        for (const id of storage.ids) {
          yield* registry.locked(id)(
            Effect.suspend(() =>
              registry.held.has(id)
                ? Effect.void
                : restoredFrom(
                    policy,
                    built,
                    registry,
                    delivery,
                    storage,
                    feeds,
                    id
                  )
            )
          );
        }
      });

    const terminatedOnRefusal = (id: string, cause: Cause.Cause<unknown>) =>
      Effect.gen(function* () {
        const existing = registry.live(id, yield* Clock.currentTimeMillis);

        if (existing !== undefined && refusalIn(cause) !== undefined) {
          yield* registry.swapHeldWorker(
            id,
            undefined,
            delivery.terminated(existing, cause)
          );
          yield* registry.dropped(id);
        }

        return yield* Effect.failCause(cause);
      });

    const subscribe = (
      subscribing: Subscribing
    ): Effect.Effect<Subscribed, unknown, unknown> =>
      Effect.gen(function* () {
        const {
          feed,
          principal,
          input,
          delivery: { url, secret },
          cursor,
          ttlMs,
        } = subscribing;

        const id = yield* idOf(subscribing);

        return yield* registry.locked(id)(
          Effect.gen(function* () {
            yield* Effect.catchCause(feed.admit, (cause) =>
              terminatedOnRefusal(id, cause)
            );

            const now = yield* Clock.currentTimeMillis;

            const granted: Granted = {
              secret,
              context: Context.merge(
                built,
                snapshotOf(yield* Effect.context<unknown>())
              ),
              kept: yield* encodeKept(storage, subscribing),
              expiresAt: now + Duration.toMillis(grantOf(ttlMs, policy)),
            };

            const existing = registry.live(id, now);

            if (existing !== undefined) {
              return yield* refreshed(existing, granted, input, now);
            }

            const subscription: Held = {
              ...granted,
              id,
              url,
              feed,
              principal,
              previous: undefined,
              health: delivering,
              watermark: cursor,
            };

            yield* delivery.verify(subscription, now);
            yield* registry.remembered(subscription, now);

            const confirmation = yield* Deferred.make<Confirmed, unknown>();

            yield* registry.swapHeldWorker(
              id,
              subscription,
              delivery.workerOf(subscription, input, cursor, confirmation)
            );

            const started = yield* Deferred.await(confirmation);

            yield* registry.kept(subscription);

            return {
              id,
              refreshBefore: iso(subscription.expiresAt),
              cursor: started.cursor,
              truncated: started.truncated,
            };
          })
        );
      });

    const unsubscribe = (
      subscription: Subscription
    ): Effect.Effect<void, unknown, unknown> =>
      Effect.flatMap(idOf(subscription), (id) =>
        registry.locked(id)(
          Effect.gen(function* () {
            if (
              registry.live(id, yield* Clock.currentTimeMillis) !== undefined
            ) {
              return yield* Effect.andThen(
                registry.swapHeldWorker(id, undefined, Effect.void),
                registry.dropped(id)
              );
            }

            if (storage !== undefined && (yield* storage.has(id))) {
              return yield* registry.dropped(id);
            }

            return yield* Event.SubscriptionError.of(
              subscription.feed.event.name,
              new Event.NotSubscribed()
            );
          })
        )
      );

    return { serve, subscribe, unsubscribe };
  });
