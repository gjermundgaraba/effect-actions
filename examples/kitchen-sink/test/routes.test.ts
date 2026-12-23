import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, flow, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AdminHttp, Http } from "../src/Api.js";
import { adminRoutes, builders, publicRoutes } from "../src/routes.js";
import { services } from "./support/services.js";

const shared = builders.pipe(Layer.provideMerge(services()));

const onPublicPort = Effect.provide(Testing.layer(publicRoutes));

const onAdminPort = Effect.provide(Testing.layer(adminRoutes));

const ada = {
  transformClient: HttpClient.mapRequest(
    flow(
      HttpClientRequest.bearerToken("ada"),
      HttpClientRequest.setHeader("x-workspace", "acme")
    )
  ),
};

const ops = {
  transformClient: HttpClient.mapRequest(
    HttpClientRequest.setHeader("x-operator-key", "ops-key")
  ),
};

const post = (path: string) =>
  HttpClient.execute(
    HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe({}))
  );

describe("the two ports", () => {
  it.effect("serve each audience its own routes, and none of the other's", () =>
    Effect.gen(function* () {
      const admin = yield* post("/admin/listWorkspaces").pipe(onPublicPort);
      const member = yield* post("/api/v1/whoAmI").pipe(onAdminPort);

      expect([admin.status, member.status]).toStrictEqual([404, 404]);
    }).pipe(Effect.provide(shared))
  );

  it.effect("run a builder once for an implementation both serve", () =>
    Effect.gen(function* () {
      const onPublic = yield* Effect.flatMap(
        ActionHttp.client(Http),
        (client) => client.getStatus()
      ).pipe(onPublicPort);

      const onAdmin = yield* Effect.flatMap(
        ActionHttp.client(AdminHttp),
        (client) => client.getStatus()
      ).pipe(onAdminPort);

      expect(onAdmin.instance).toBe(onPublic.instance);
    }).pipe(Effect.provide(shared))
  );

  it.effect(
    "share their services: a workspace suspended on one is refused on the other",
    () =>
      Effect.gen(function* () {
        const whoAmI = Effect.flatMap(ActionHttp.client(Http, ada), (client) =>
          client.whoAmI()
        );

        expect(yield* whoAmI.pipe(onPublicPort)).toMatchObject({ id: "ada" });

        const suspended = yield* Effect.flatMap(
          ActionHttp.client(AdminHttp, ops),
          (client) => client.suspendWorkspace({ workspace: "acme" })
        ).pipe(onAdminPort);

        expect(suspended).toStrictEqual({
          slug: "acme",
          name: "Acme",
          suspended: true,
        });

        const refused = yield* Effect.flip(whoAmI).pipe(onPublicPort);

        expect(refused).toBeInstanceOf(Action.Forbidden);
        expect(refused.message).toBe("This workspace is suspended.");
      }).pipe(Effect.provide(shared))
  );
});
