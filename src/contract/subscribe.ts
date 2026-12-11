import { Schema, Struct } from "effect";

import { CallbackUrl, WebhookSecret } from "./callback.js";
import * as Event from "./Event.js";
import { SubscriptionOf } from "./push.js";

export const deliveryUnsupported = (
  event: string,
  mode: "push" | "webhook"
): Event.SubscriptionError =>
  Event.SubscriptionError.of(
    event,
    new Event.Unsupported({ feature: "deliveryMode", value: mode })
  );

export const WebhookCallback = Schema.Struct({
  url: CallbackUrl,
  secret: WebhookSecret,
});

export const WebhookTarget = WebhookCallback.mapFields(Struct.pick(["url"]));

export const ttlMs = Schema.optional(Schema.NullOr(Schema.Finite)).annotate({
  description:
    "The lifetime it suggests, in milliseconds; the answer's refreshBefore is the grant.",
});

const webhookFields = {
  delivery: WebhookCallback,
  ttlMs,
};

export const WebhookSubscriptionOf = (event: Event.Any) =>
  SubscriptionOf(event).pipe(Schema.fieldsAssign(webhookFields));

export type AnyWebhookSubscription = ReturnType<
  typeof WebhookSubscriptionOf
>["Type"];

export const WebhookCancellationOf = (event: Event.Any) =>
  Schema.Struct({ input: event.input, delivery: WebhookTarget });

export type AnyWebhookCancellation = ReturnType<
  typeof WebhookCancellationOf
>["Type"];

export const DeliveryStatus = Schema.Struct({
  active: Schema.Boolean,
  lastDeliveryAt: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Event.CallbackCategory),
  failedSince: Schema.optional(Schema.String),
});

export type DeliveryStatus = typeof DeliveryStatus.Type;

export const Subscribed = Schema.Struct({
  id: Schema.String,
  refreshBefore: Schema.NullOr(Schema.String),
  cursor: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean,
  deliveryStatus: Schema.optional(DeliveryStatus),
});

export type Subscribed = typeof Subscribed.Type;
