import { Effect } from "effect";
import type { EntityAddress } from "effect/cluster";

import type { Host } from "../contract/host.js";

export const entityHost = (
  { entityType, entityId }: EntityAddress.EntityAddress,
  until: (at: number) => Effect.Effect<void>
): (typeof Host)["Service"] => ({
  webhooks: {
    storePath: ["entity-webhook", entityType, entityId],
    waitUntil: until,
    expiry: () => Effect.never,
  },
  emitRefused:
    "a cluster entity runs no log source's emit stream, as Effect's entity reaper stops the entity while it runs and what it sends meanwhile is lost (append with Events.publish from a handler, or serve the event from a surface outside the entity)",
});
