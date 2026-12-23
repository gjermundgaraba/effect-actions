import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { fakeFarm } from "../../src/platform/fake-farm.js";
import { printFarm } from "../../src/platform/print-farm.js";
import { printers } from "../../src/printers/handlers.js";

const farmOver = (upstream: Layer.Layer<HttpClient.HttpClient>) =>
  printFarm.pipe(
    Layer.provide(upstream),
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({
          FARM_URL: "https://farm.example.test",
          FARM_USER: "agent",
          FARM_PASSWORD: "secret",
        })
      )
    )
  );

const noting = (sent: string[]) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(
      HttpClient.HttpClient,
      HttpClient.tapRequest((request) =>
        Effect.sync(() => sent.push(`${request.method} ${request.url}`))
      )
    )
  ).pipe(Layer.provide(fakeFarm));

describe("printers, in process", () => {
  it.effect(
    "refuses an id that could leave its place in the farm's URL, sending nothing",
    () => {
      const sent: string[] = [];

      return Effect.gen(function* () {
        const client = yield* Action.client(printers);

        for (const printer_id of [
          "..",
          "mk4-1/../..",
          "mk4-1?force=true",
          "",
        ]) {
          const refused = yield* Effect.flip(
            client.cancel_print({ printer_id })
          );

          expect(refused).toBeInstanceOf(Action.InvalidInput);
        }

        expect(sent).toStrictEqual(["POST /api/login"]);
      }).pipe(Effect.provide(farmOver(noting(sent))));
    }
  );
});
