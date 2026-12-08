import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as RequestPolicy from "@gjermundgaraba/effect-actions/RequestPolicy";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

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
  Effect.map(
    adminUrl,
    (url) => RequestPolicy.make({ publicUrl: new URL(url) }).middleware.layer
  )
);

export const cors = Layer.unwrap(
  Effect.map(allowedOrigins, (origins) =>
    HttpRouter.cors({
      allowedOrigins: origins,
      allowedMethods: ["POST", "DELETE"],
      allowedHeaders: [...ActionMcp.allowedHeaders, "X-Workspace"],
      exposedHeaders: ActionMcp.exposedHeaders,
    })
  )
);
