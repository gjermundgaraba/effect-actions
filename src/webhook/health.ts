import { DateTime, Duration, Schema } from "effect";

import { CallbackCategory } from "../contract/Event.js";
import type { DeliveryStatus } from "../contract/subscribe.js";

const LastDeliveryAt = Schema.NullOr(Schema.Finite);

const Failed = {
  lastDeliveryAt: LastDeliveryAt,
  lastError: CallbackCategory,
  failedSince: Schema.Finite,
};

export const Health = Schema.Union([
  Schema.TaggedStruct("Delivering", {
    lastDeliveryAt: LastDeliveryAt,
    lastError: Schema.NullOr(CallbackCategory),
  }),
  Schema.TaggedStruct("Failing", { ...Failed, retryAt: Schema.Finite }),
  Schema.TaggedStruct("Suspended", Failed),
]);

export type Health = typeof Health.Type;

export type HealthEvent =
  | { readonly _tag: "Delivered"; readonly at: number }
  | {
      readonly _tag: "AttemptFailed";
      readonly category: CallbackCategory;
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

export const healthTransition = (retryForMs: number) => {
  const failed = (
    lastDeliveryAt: number | null,
    lastError: CallbackCategory,
    failedSince: number,
    at: number
  ): Health =>
    at - failedSince >= retryForMs
      ? { _tag: "Suspended", lastDeliveryAt, lastError, failedSince }
      : {
          _tag: "Failing",
          lastDeliveryAt,
          lastError,
          failedSince,
          retryAt: retryAtOf(failedSince, at),
        };

  return (health: Health, event: HealthEvent): Health => {
    const { lastDeliveryAt } = health;

    switch (health._tag) {
      case "Delivering": {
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
          return event.category === health.lastError
            ? health
            : { ...health, lastError: event.category };
        }

        return failed(lastDeliveryAt, event.category, event.at, event.at);
      }

      case "Failing": {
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
          return {
            _tag: "Delivering",
            lastDeliveryAt,
            lastError: event.category,
          };
        }

        return failed(
          lastDeliveryAt,
          event.category,
          health.failedSince,
          event.at
        );
      }

      case "Suspended": {
        return event._tag === "Refreshed"
          ? { _tag: "Delivering", lastDeliveryAt, lastError: health.lastError }
          : health;
      }
    }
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
