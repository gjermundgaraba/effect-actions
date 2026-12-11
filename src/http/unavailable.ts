import { Cause, Effect, ErrorReporter, Layer } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

import { isRefusal, plain, responseOf } from "../authentication/refusal.js";
import { isUnavailable, Unavailable } from "../contract/errors.js";

export class RetryAfter extends HttpApiMiddleware.Service<RetryAfter>()(
  "effect-actions/http/RetryAfter"
) {}

export const retryAfter = Layer.succeed(RetryAfter, (route) =>
  route.pipe(
    Effect.catchIf(isRefusal, (error) => Effect.succeed(plain(error))),
    Effect.catchIf(isUnavailable, (error) =>
      Effect.as(
        ErrorReporter.report(Cause.fail(error)),
        responseOf(Unavailable, error)
      )
    )
  )
);
