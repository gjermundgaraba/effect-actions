import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import * as Stored from "@gjermundgaraba/effect-actions/Stored";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { Auth } from "../src/platform/better-auth.js";
import { layerNoteStore } from "../src/platform/notes.js";
import { routes } from "../src/routes.js";

const listening = HttpRouter.serve(routes, {
  disableLogger: true,
  disableListenLog: true,
}).pipe(
  Layer.provideMerge(
    NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })
  ),
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provide([layerNoteStore, Stored.layerIdempotency]),
  Layer.provide(SqliteClient.layer({ filename: ":memory:" }))
);

describe("the notes, on a listening port", () => {
  it.effect(
    "signs up through Better Auth's own route, whose URL a server hands on whole",
    () =>
      Effect.gen(function* () {
        const server = yield* HttpServer.HttpServer;
        const url = HttpServer.formatAddress(server.address);

        const signUp = yield* Effect.promise(
          async () =>
            await fetch(`${url}/api/auth/sign-up/email`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "http://localhost:3000",
              },
              body: JSON.stringify({
                email: "ada@example.com",
                password: "a-long-password",
                name: "Ada",
              }),
            })
        );

        expect(signUp.status).toBe(200);

        const whoAmI = yield* Effect.promise(
          async () =>
            await fetch(`${url}/api/whoAmI`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                cookie: signUp.headers.getSetCookie()[0]?.split(";")[0] ?? "",
              },
              body: "{}",
            })
        );

        expect(
          yield* Effect.promise(async () => await whoAmI.json())
        ).toHaveProperty("email", "ada@example.com");
      }).pipe(Effect.provide(listening))
  );
});
