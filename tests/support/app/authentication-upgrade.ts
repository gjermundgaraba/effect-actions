import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Effect, Option } from "effect";
import { HttpServerResponse } from "effect/http";

import { protectedResource, verify } from "./authentication.js";
import type { Actor } from "./authorization.js";

export const admit = (
  authorization: string | undefined
): Effect.Effect<Actor, Response> => {
  const token = Authentication.bearerTokenOf(authorization);

  return Effect.fromOption(token, () => new Action.Unauthenticated()).pipe(
    Effect.flatMap((credential) => verify({ credential })),
    Effect.filterOrFail(
      (actor) => actor.permissions.includes("users:write"),
      () =>
        new Action.Forbidden({
          message: "Requires users:write.",
          scopes: ["users:write"],
        })
    ),
    Effect.mapError((error) =>
      HttpServerResponse.toWeb(
        Authentication.refusalResponse(error, {
          protectedResource,
          scheme: Option.isSome(token) ? "bearer" : undefined,
        })
      )
    )
  );
};
