import { Duration, Effect } from "effect";
import { RateLimiter } from "effect/persistence";

import { CurrentMember } from "../identity/Identity.js";
import type { Member } from "../identity/Identity.js";
import { RateLimited } from "./Issues.js";

const limit = (name: string, max: number) =>
  Effect.map(
    RateLimiter.RateLimiter,
    (limiter) =>
      <A, E, R>(run: (member: Member) => Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const member = yield* CurrentMember;

          yield* limiter
            .consume({
              key: JSON.stringify([name, member.workspace, member.id]),
              limit: max,
              window: "1 minute",
              onExceeded: "fail",
            })
            .pipe(
              Effect.catchReason(
                "RateLimiterError",
                "RateLimitExceeded",
                ({ retryAfter }) =>
                  Effect.fail(
                    new RateLimited({
                      retryAfterSeconds: Duration.toSeconds(retryAfter),
                    })
                  ),
                Effect.die
              )
            );

          return yield* run(member);
        })
  );

export const writeLimit = limit("writes", 10);

export const exportLimit = limit("exports", 2);
