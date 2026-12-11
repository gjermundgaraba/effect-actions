import { Context, Effect, Option } from "effect";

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
import { slept } from "./wake.js";

export type Protected = Event.Any & {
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

export const WebhookHost = Context.Reference<{
  readonly storePath: readonly string[];
  readonly waitUntil: (at: number) => Effect.Effect<void>;
  readonly expiry: (at: number) => Effect.Effect<void>;
}>("effect-actions/WebhookHost", {
  defaultValue: () => ({
    storePath: ["webhook"],
    waitUntil: slept,
    expiry: slept,
  }),
});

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

export interface Subscriber extends Pick<Subscribing, "feed" | "principal"> {
  readonly webhooks: WebhookHolder;
}

export const webhookSubscriber = (
  feed: Feed,
  webhooks: Option.Option<WebhookHolder>
): Option.Option<Effect.Effect<Subscriber, never, unknown>> =>
  offeredByWebhook(feed)
    ? Option.map(
        feed.webhooks === undefined ? webhooks : Option.some(feed.webhooks),
        (holder) =>
          Effect.map(Effect.service(feed.event.caller), (identity) => ({
            webhooks: holder,
            feed,
            principal: feed.keyed.principal(identity),
          }))
      )
    : Option.none();

export const subscriberOf = (
  feed: Feed,
  webhooks: Option.Option<WebhookHolder>
): Effect.Effect<Subscriber, Event.SubscriptionError, unknown> =>
  Option.getOrElse(webhookSubscriber(feed, webhooks), () =>
    Effect.fail(deliveryUnsupported(feed.event.name, "webhook"))
  );

export const webhookAnswers = (
  feed: Feed,
  webhooks: Option.Option<WebhookHolder>
) => {
  const served = subscriberOf(feed, webhooks);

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
  const webhooks = yield* Effect.serviceOption(Webhooks);
  const delivered = feeds.filter(deliversByWebhook);

  if (Option.isSome(webhooks) && delivered.length > 0) {
    yield* webhooks.value.serve(delivered);
  }

  return webhooks;
});
