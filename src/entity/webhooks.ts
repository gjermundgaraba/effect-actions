import { Effect, Option } from "effect";
import type { EntityAddress } from "effect/cluster";

import type { Feed } from "../contract/feed.js";
import type { Host } from "../contract/host.js";
import { deliveryUnsupported } from "../contract/subscribe.js";
import { servingWebhooks, webhookAnswers } from "../contract/webhooks.js";
import type { WebhookAnswers } from "../contract/webhooks.js";

const pollingRefused = ({ event }: Feed) =>
  Effect.logWarning(
    `An entity refused a webhook subscription to "${event.name}", whose check source is not notified: its timer would be cut by Effect's entity reaper and keep a Durable Object awake (mark the source notified, notifying after each write, or serve the event's webhooks from a surface outside the entity)`
  );

export const heldWebhooks = Effect.fnUntraced(function* (
  feeds: readonly Feed[]
) {
  const webhooks = yield* servingWebhooks(feeds.filter(({ polls }) => !polls));

  return (feed: Feed): WebhookAnswers => {
    const answers = webhookAnswers(feed, webhooks);

    return !feed.polls || Option.isNone(webhooks)
      ? answers
      : {
          ...answers,
          subscribe: () =>
            Effect.andThen(
              pollingRefused(feed),
              Effect.fail(deliveryUnsupported(feed.event.name, "webhook"))
            ),
        };
  };
});

export const entityHost = (
  { entityType, entityId }: EntityAddress.EntityAddress,
  until: (at: number) => Effect.Effect<void>
): (typeof Host)["Service"] => ({
  storePath: ["entity-webhook", entityType, entityId],
  waitUntil: until,
  expiry: () => Effect.never,
  runsEmit: false,
});
