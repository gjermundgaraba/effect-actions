import { DateTime, Duration, Schema } from "effect";

import * as Event from "../contract/Event.js";
import type { DeliveryStatus } from "../contract/subscribe.js";

const LastDeliveryAt = Schema.NullOr(Schema.Finite);

const Failed = {
  lastDeliveryAt: LastDeliveryAt,
  lastError: Event.CallbackCategory,
  failedSince: Schema.Finite,
};

export const Health = Schema.Union([
  Schema.TaggedStruct("Delivering", {
    lastDeliveryAt: LastDeliveryAt,
    lastError: Schema.NullOr(Event.CallbackCategory),
  }),
  Schema.TaggedStruct("Failing", { ...Failed, retryAt: Schema.Finite }),
  Schema.TaggedStruct("Suspended", Failed),
]);

export type Health = typeof Health.Type;

export type HealthEvent =
  | { readonly _tag: "Delivered"; readonly at: number }
  | {
      readonly _tag: "AttemptFailed";
      readonly category: Event.CallbackCategory;
      readonly final: boolean;
      readonly at: number;
    }
  | { readonly _tag: "Refreshed" };

export const delivering: Health = {
  _tag: "Delivering",
  lastDeliveryAt: null,
  lastError: null,
};

const retryAtOf = (failedSince: number, at: number) =>
  at +
  Duration.toMillis(
    Duration.clamp(Duration.millis(at - failedSince), {
      minimum: Duration.seconds(1),
      maximum: Duration.minutes(5),
    })
  );

export const healthTransition =
  (retryForMs: number) =>
  (health: Health, event: HealthEvent): Health => {
    if (health._tag === "Suspended") {
      return event._tag === "Refreshed"
        ? {
            _tag: "Delivering",
            lastDeliveryAt: health.lastDeliveryAt,
            lastError: health.lastError,
          }
        : health;
    }

    if (event._tag === "Refreshed") {
      return health;
    }

    if (event._tag === "Delivered") {
      return {
        _tag: "Delivering",
        lastDeliveryAt: event.at,
        lastError: null,
      };
    }

    if (event.final) {
      return health._tag === "Delivering" && event.category === health.lastError
        ? health
        : {
            _tag: "Delivering",
            lastDeliveryAt: health.lastDeliveryAt,
            lastError: event.category,
          };
    }

    const failedSince =
      health._tag === "Failing" ? health.failedSince : event.at;

    const failure = {
      lastDeliveryAt: health.lastDeliveryAt,
      lastError: event.category,
      failedSince,
    };

    return event.at - failedSince >= retryForMs
      ? { _tag: "Suspended", ...failure }
      : {
          _tag: "Failing",
          ...failure,
          retryAt: retryAtOf(failedSince, event.at),
        };
  };

export const iso = (millis: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis));

export const statusOf = (health: Health): DeliveryStatus => {
  const lastDeliveryAt =
    health.lastDeliveryAt === null ? null : iso(health.lastDeliveryAt);

  if (health._tag === "Delivering") {
    return { active: true, lastDeliveryAt, lastError: health.lastError };
  }

  return {
    active: health._tag === "Failing",
    lastDeliveryAt,
    lastError: health.lastError,
    failedSince: iso(health.failedSince),
  };
};
