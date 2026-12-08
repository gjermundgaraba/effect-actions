import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { ByteSize, Config, Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { NoteStore } from "./notes/store.js";
import { routes } from "./routes.js";

const server = Layer.unwrap(
  Effect.gen(function* () {
    const host = yield* Config.String("HOST").pipe(
      Config.withDefault("127.0.0.1")
    );

    const port = yield* Config.Port("PORT").pipe(Config.withDefault(3000));

    return HttpRouter.serve(routes).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { host, port })),
      Layer.provide(
        Layer.succeed(HttpServerRequest.MaxBodySize, ByteSize.mebibytes(1))
      ),
      Layer.provide([NoteStore.layerMemory, Action.layerIdempotency])
    );
  })
);

Layer.launch(server).pipe(NodeRuntime.runMain());
