import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AdminHttp } from "../../src/Api.js";
import { memory } from "../../src/memory.js";
import { adminRoutes } from "../../src/routes.js";
import { reachedAtLocalhost } from "../support/services.js";

const served = Testing.layer(adminRoutes).pipe(
  Layer.provide([memory, reachedAtLocalhost])
);

const key = (operatorKey: string) => ({
  transformClient: HttpClient.mapRequest(
    HttpClientRequest.setHeader("x-operator-key", operatorKey)
  ),
});

describe("the operators", () => {
  it.effect("are authorized by the grants stored for their key", () =>
    Effect.gen(function* () {
      const support = yield* ActionHttp.client(AdminHttp, key("support-key"));
      const ops = yield* ActionHttp.client(AdminHttp, key("ops-key"));

      expect((yield* support.listWorkspaces()).workspaces).toHaveLength(2);

      const refused = yield* Effect.flip(
        support.suspendWorkspace({ workspace: "acme" })
      );

      expect(refused).toBeInstanceOf(Action.Forbidden);
      expect(refused).not.toHaveProperty("scopes");
      expect(refused.message).toBe("Requires the workspaces:suspend grant.");
      expect(yield* ops.suspendWorkspace({ workspace: "acme" })).toMatchObject({
        suspended: true,
      });
    }).pipe(Effect.provide(served))
  );
});
