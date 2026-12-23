import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import { CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";

const Protected = Action.make("protected", {
  description: "Protected",
  readOnly: true,
  caller: CurrentActor,
  success: Schema.String,
});

describe("a binding's native api", () => {
  it.effect(
    "holding a protected action, fails to build under the native HttpApiBuilder",
    () =>
      Effect.gen(function* () {
        const guarded = ActionHttp.make([Protected], { authentication: Login });
        const groupTypedAsString: string = "api";

        const exit = yield* Effect.exit(
          Layer.build(
            HttpApiBuilder.group(guarded.api, groupTypedAsString, (handlers) =>
              handlers.handleAll({ protected: () => Effect.succeed("ok") })
            )
          )
        );

        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
          "Service not found: effect-actions/Authentication/Security/"
        );
      })
  );
});
