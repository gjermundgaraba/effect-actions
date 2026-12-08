import * as RequestPolicy from "@gjermundgaraba/effect-actions/RequestPolicy";
import { Effect, Layer } from "effect";

import { adminUrl, allowedOrigins, publicUrl } from "./config.js";

export const requestPolicy = Layer.unwrap(
  Effect.gen(function* () {
    const policy = RequestPolicy.make({
      publicUrl: new URL(yield* publicUrl),
      allowedOrigins: yield* allowedOrigins,
    });

    return policy.middleware.layer;
  })
);

export const adminPolicy = Layer.unwrap(
  Effect.gen(function* () {
    const policy = RequestPolicy.make({ publicUrl: new URL(yield* adminUrl) });

    return policy.middleware.layer;
  })
);
