import { describe, expect, it } from "@effect/vitest";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Array, Effect, flow, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

import { Http } from "../../src/Api.js";
import { QuotaExceeded } from "../../src/identity/Identity.js";
import { memory } from "../../src/memory.js";
import { publicRoutes, rpc } from "../../src/routes.js";
import { Rpc } from "../../src/Rpc.js";
import { services } from "../support/services.js";

const server = rpc.pipe(
  Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
  Layer.provide(RpcSerialization.layerJson)
);

const protocol = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
  Layer.provide(RpcSerialization.layerJson)
);

const socket = protocol.pipe(Layer.provide(Testing.layer(server)));

const served = socket.pipe(Layer.provideMerge(memory));

const servedWithHttp = protocol.pipe(
  Layer.provideMerge(Testing.layer(Layer.merge(server, publicRoutes))),
  Layer.provide(services())
);

const as = (session: string) =>
  RpcClient.withHeaders({ cookie: `tracker_session=${session}` });

describe("a session cookie, over RPC", () => {
  it.effect("authenticates each message", () =>
    Effect.gen(function* () {
      const client = yield* ActionRpc.client(Rpc);

      const issue = yield* client
        .createIssue({ title: "Crash", body: "" })
        .pipe(as("ada-at-acme"));

      expect(issue.id).toBe("ACME-1");
      expect(yield* client.whoAmI().pipe(as("grace-at-globex"))).toMatchObject({
        workspace: "globex",
      });
      expect(
        yield* client.listIssues().pipe(as("grace-at-globex"))
      ).toStrictEqual({
        issues: [],
      });
    }).pipe(Effect.scoped, Effect.provide(served))
  );

  it.effect(
    "spends the one request quota its member also spends over HTTP",
    () =>
      Effect.gen(function* () {
        const rpcs = yield* ActionRpc.client(Rpc);

        const http = yield* ActionHttp.client(Http, {
          transformClient: HttpClient.mapRequest(
            flow(
              HttpClientRequest.bearerToken("ada"),
              HttpClientRequest.setHeader("x-workspace", "acme")
            )
          ),
        });

        yield* Effect.forEach(Array.range(1, 30), () => http.whoAmI());
        yield* Effect.forEach(Array.range(1, 30), () =>
          rpcs.whoAmI().pipe(as("ada-at-acme"))
        );

        expect(
          yield* Effect.flip(rpcs.whoAmI().pipe(as("ada-at-acme")))
        ).toBeInstanceOf(QuotaExceeded);
        expect(yield* Effect.flip(http.whoAmI())).toBeInstanceOf(QuotaExceeded);
      }).pipe(Effect.scoped, Effect.provide(servedWithHttp))
  );
});
