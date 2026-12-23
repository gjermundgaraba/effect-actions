import { describe, expect, it } from "@effect/vitest";
import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Fiber, Layer, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { TestClock } from "effect/testing";

import { BuildFinished } from "../src/builds/Builds.js";
import { routes } from "../src/routes.js";
import { Rpc } from "../src/Rpc.js";
import { inMemory } from "./support/memory.js";

const served = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
  Layer.provide(RpcSerialization.layerNdjson),
  Layer.provide(Testing.layer(routes)),
  Layer.provide(inMemory())
);

const as = (token: string) =>
  RpcClient.withHeaders({ authorization: `Bearer ${token}` });

describe("the service, over RPC", () => {
  it.effect("streams each build a member may see, as a call finishes it", () =>
    Effect.gen(function* () {
      const client = yield* ActionRpc.client(Rpc);

      const watched = yield* client
        .watch(BuildFinished)
        .pipe(Stream.take(1), Stream.runCollect, as("grace"), Effect.forkChild);

      yield* TestClock.adjust("0 millis");
      yield* client
        .finishBuild({ pipeline: "api", status: "passed" })
        .pipe(as("ada"));
      yield* client
        .finishBuild({ pipeline: "web", status: "passed" })
        .pipe(as("ada"));

      expect(yield* Fiber.join(watched)).toMatchObject([
        { _tag: "Occurrence", data: { id: "build-2", pipeline: "web" } },
      ]);
    }).pipe(Effect.scoped, Effect.provide(served))
  );
});
