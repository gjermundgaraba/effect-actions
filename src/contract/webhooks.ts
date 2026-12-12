import { Array, Context, Effect, Option } from "effect";

import { Anyone } from "./caller.js";
import type { Keyed } from "./caller.js";
import type * as Event from "./Event.js";
import type { Feed } from "./feed.js";
import { deliveryUnsupported } from "./subscribe.js";
import type {
  AnyWebhookCancellation,
  AnyWebhookSubscription,
  Subscribed,
} from "./subscribe.js";

type Protected = Event.Any & {
  readonly caller: Exclude<Event.Any["caller"], typeof Anyone>;
};

export interface WebhookFeed extends Feed {
  readonly event: Protected;
  readonly keyed: Keyed;
}

export interface Subscription extends AnyWebhookCancellation {
  readonly feed: WebhookFeed;
  readonly principal: string;
}

export interface Subscribing extends AnyWebhookSubscription {
  readonly feed: WebhookFeed;
  readonly principal: string;
}

export class Webhooks extends Context.Service<
  Webhooks,
  {
    readonly serve: (
      feeds: readonly WebhookFeed[]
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
  offersWebhook(feed.event) && feed.keyed !== undefined;

const deliversByWebhook = (feed: Feed): feed is WebhookFeed =>
  feed.webhooks === undefined && offeredByWebhook(feed);

interface Subscriber extends Pick<Subscribing, "feed" | "principal"> {
  readonly webhooks: WebhookHolder;
}

export const webhookSubscriber = (
  feed: Feed,
  maybeWebhooks: Option.Option<WebhookHolder>
): Option.Option<Effect.Effect<Subscriber, never, unknown>> =>
  offeredByWebhook(feed)
    ? Option.map(
        feed.webhooks === undefined
          ? maybeWebhooks
          : Option.some(feed.webhooks),
        (holder) =>
          Effect.map(Effect.service(feed.event.caller), (identity) => ({
            webhooks: holder,
            feed,
            principal: feed.keyed.principal(identity),
          }))
      )
    : Option.none();

const subscriberOf = (
  feed: Feed,
  maybeWebhooks: Option.Option<WebhookHolder>
): Effect.Effect<Subscriber, Event.SubscriptionError, unknown> =>
  Option.getOrElse(webhookSubscriber(feed, maybeWebhooks), () =>
    Effect.fail(deliveryUnsupported(feed.event.name, "webhook"))
  );

export const webhookAnswers = (
  feed: Feed,
  maybeWebhooks: Option.Option<WebhookHolder>
) => {
  const served = subscriberOf(feed, maybeWebhooks);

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

export type WebhookAnswers = ReturnType<typeof webhookAnswers>;

export const servingWebhooks = Effect.fnUntraced(function* (
  feeds: readonly Feed[]
) {
  const maybeWebhooks = yield* Effect.serviceOption(Webhooks);
  const delivered = Array.filter(feeds, deliversByWebhook);

  if (Option.isSome(maybeWebhooks) && Array.isArrayNonEmpty(delivered)) {
    yield* maybeWebhooks.value.serve(delivered);
  }

  return maybeWebhooks;
});
