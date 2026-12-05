import { Context, Effect, Option } from "effect";

import { Anyone } from "./caller.js";
import type { Keyed } from "./caller.js";
import type * as Event from "./Event.js";
import { acquireFeeds } from "./feed.js";
import type { AnyEventImplementation, Feed } from "./feed.js";
import { deliveryUnsupported } from "./subscribe.js";
import type {
  AnyWebhookCancellation,
  AnyWebhookSubscription,
  Subscribed,
} from "./subscribe.js";

export type Protected = Event.Any & {
  readonly caller: Exclude<Event.Any["caller"], typeof Anyone>;
};

export interface WebhookFeed extends Feed {
  readonly event: Protected;
}

export interface Subscription extends AnyWebhookCancellation {
  readonly feed: WebhookFeed;
  readonly principal: string;
}

export interface Subscribing extends AnyWebhookSubscription {
  readonly feed: WebhookFeed;
  readonly principal: string;
  readonly keyed: Keyed;
}

export class Webhooks extends Context.Service<
  Webhooks,
  {
    readonly serve: (
      feeds: readonly WebhookFeed[],
      keyed: Keyed
    ) => Effect.Effect<void, never, unknown>;
    readonly subscribe: (
      subscribing: Subscribing
    ) => Effect.Effect<Subscribed, unknown, unknown>;
    readonly unsubscribe: (
      subscription: Subscription
    ) => Effect.Effect<void, unknown, unknown>;
  }
>()("effect-actions/Webhooks") {}

export type WebhookHolder = Pick<
  Webhooks["Service"],
  "subscribe" | "unsubscribe"
>;

export const offersWebhook = (event: Event.Any): event is Protected =>
  event.caller !== Anyone;

const offeredByWebhook = (feed: Feed): feed is WebhookFeed =>
  offersWebhook(feed.event);

const deliversByWebhook = (feed: Feed): feed is WebhookFeed =>
  feed.reachedEntityWebhooks === undefined && offeredByWebhook(feed);

export interface Subscriber extends Pick<
  Subscribing,
  "feed" | "keyed" | "principal"
> {
  readonly webhooks: WebhookHolder;
}

export const webhookSubscriber = (
  feed: Feed,
  keyed: Keyed | undefined,
  webhooks: Option.Option<WebhookHolder>
): Option.Option<Effect.Effect<Subscriber, never, unknown>> =>
  keyed !== undefined && offeredByWebhook(feed)
    ? Option.map(
        feed.reachedEntityWebhooks === undefined
          ? webhooks
          : Option.some(feed.reachedEntityWebhooks),
        (holder) =>
          Effect.map(Effect.service(feed.event.caller), (identity) => ({
            webhooks: holder,
            feed,
            keyed,
            principal: keyed.principal(identity),
          }))
      )
    : Option.none();

export const subscriberOf = (
  feed: Feed,
  keyed: Keyed | undefined,
  webhooks: Option.Option<WebhookHolder>
): Effect.Effect<Subscriber, Event.SubscriptionError, unknown> =>
  Option.getOrElse(webhookSubscriber(feed, keyed, webhooks), () =>
    Effect.fail(deliveryUnsupported(feed.event.name, "webhook"))
  );

export const webhookAnswers = (
  feed: Feed,
  keyed: Keyed | undefined,
  webhooks: Option.Option<WebhookHolder>
) => {
  const served = subscriberOf(feed, keyed, webhooks);

  return {
    subscribe: (payload: AnyWebhookSubscription) =>
      Effect.flatMap(served, ({ webhooks: holder, ...subscriber }) =>
        holder.subscribe({ ...payload, ...subscriber })
      ),
    unsubscribe: (payload: AnyWebhookCancellation) =>
      Effect.flatMap(
        served,
        ({ webhooks: holder, feed: subscribed, principal }) =>
          holder.unsubscribe({ ...payload, feed: subscribed, principal })
      ),
  };
};

export const servingFeeds = Effect.fnUntraced(function* (
  events: readonly AnyEventImplementation[],
  keyed: Keyed | undefined,
  holds: (feed: Feed) => boolean = () => true
) {
  const feeds = yield* acquireFeeds(events);
  const webhooks = yield* Effect.serviceOption(Webhooks);
  const delivered = feeds.filter(deliversByWebhook).filter(holds);

  if (Option.isSome(webhooks) && keyed !== undefined) {
    yield* webhooks.value.serve(delivered, keyed);
  }

  return { feeds, webhooks };
});
