import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

import { allowedOrigins } from "./config.js";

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
