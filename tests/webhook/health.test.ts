import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { CallbackCategory } from "../../src/contract/Event.js";
import type { DeliveryStatus } from "../../src/contract/subscribe.js";
import {
  delivering,
  healthTransition,
  statusOf,
} from "../../src/webhook/health.js";
import type { Health, HealthEvent } from "../../src/webhook/health.js";

const retryForMs = 10_000;

const transition = healthTransition(retryForMs);

const iso = (millis: number) => new Date(millis).toISOString();

const after = (health: Health, ...events: readonly HealthEvent[]) => {
  let current = health;

  for (const event of events) {
    current = transition(current, event);
  }

  return current;
};

const failed = (
  at: number,
  category: CallbackCategory = "http_5xx",
  final = false
): HealthEvent => ({ _tag: "AttemptFailed", category, final, at });

const delivered = (at: number): HealthEvent => ({ _tag: "Delivered", at });

const refreshed: HealthEvent = { _tag: "Refreshed" };

const Wait = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: retryForMs / 2 })
);

const Step = Schema.Union([
  Schema.TaggedStruct("Delivered", { wait: Wait }),
  Schema.TaggedStruct("Outage", {
    wait: Wait,
    attempts: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
    category: CallbackCategory,
  }),
  Schema.TaggedStruct("FinalFailure", {
    wait: Wait,
    category: CallbackCategory,
  }),
  Schema.TaggedStruct("Refreshed", {}),
]);

const Steps = Schema.Array(Step).check(Schema.isMaxLength(20));

const eventsOf = (steps: typeof Steps.Type) => {
  let at = 0;

  return steps.flatMap((step): readonly HealthEvent[] => {
    if (step._tag === "Refreshed") {
      return [refreshed];
    }

    const attempts = step._tag === "Outage" ? step.attempts : 1;

    return Array.from({ length: attempts }, () => {
      at += step.wait;

      return step._tag === "Delivered"
        ? delivered(at)
        : failed(at, step.category, step._tag === "FinalFailure");
    });
  });
};

interface Modeled {
  readonly active: boolean;
  readonly lastDeliveryAt: number | null;
  readonly lastError: CallbackCategory | null;
  readonly failedSince: number | undefined;
  readonly retryAt: number | undefined;
}

const modeled = (model: Modeled, event: HealthEvent): Modeled => {
  if (event._tag === "Refreshed") {
    return model.active
      ? model
      : { ...model, active: true, failedSince: undefined };
  }

  if (!model.active) {
    return model;
  }

  if (event._tag === "Delivered") {
    return {
      active: true,
      lastDeliveryAt: event.at,
      lastError: null,
      failedSince: undefined,
      retryAt: undefined,
    };
  }

  if (event.final) {
    return {
      ...model,
      lastError: event.category,
      failedSince: undefined,
      retryAt: undefined,
    };
  }

  const failedSince = model.failedSince ?? event.at;
  const active = event.at - failedSince < retryForMs;
  const backoff = Math.min(Math.max(event.at - failedSince, 1000), 300_000);

  return {
    ...model,
    active,
    lastError: event.category,
    failedSince,
    retryAt: active ? event.at + backoff : undefined,
  };
};

const expectedOf = ({
  active,
  lastDeliveryAt,
  lastError,
  failedSince,
}: Modeled): DeliveryStatus => ({
  active,
  lastDeliveryAt: lastDeliveryAt === null ? null : iso(lastDeliveryAt),
  lastError,
  ...(failedSince === undefined ? {} : { failedSince: iso(failedSince) }),
});

it.prop(
  "answers the status and retry time an independent model of active, lastError, failedSince and the backoff reaches through any sequence of deliveries, outages, final failures and refreshes",
  { steps: Steps },
  ({ steps }) => {
    let health = delivering;

    let model: Modeled = {
      active: true,
      lastDeliveryAt: null,
      lastError: null,
      failedSince: undefined,
      retryAt: undefined,
    };

    for (const event of eventsOf(steps)) {
      health = after(health, event);
      model = modeled(model, event);

      expect(statusOf(health)).toStrictEqual(expectedOf(model));
      expect(health._tag === "Failing" ? health.retryAt : undefined).toBe(
        model.retryAt
      );
    }
  }
);
