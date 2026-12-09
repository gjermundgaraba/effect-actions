import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { SqliteClient } from "@effect/sql-sqlite-node";
import * as Stored from "@gjermundgaraba/effect-actions/Stored";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";

import { Auth } from "./platform/better-auth.js";
import { layerNoteStore } from "./platform/notes.js";
import { routes } from "./routes.js";

const demoListen = { host: "127.0.0.1", port: 3000 };

const demoDatabase = SqliteClient.layer({ filename: "better-auth-notes.db" });

HttpRouter.serve(routes).pipe(
  Layer.provide(Layer.effectDiscard(Auth.migrate)),
  Layer.provideMerge(Auth.layer),
  Layer.provide([layerNoteStore, Stored.layerIdempotency]),
  Layer.provide(demoDatabase),
  Layer.provide(NodeHttpServer.layer(createServer, demoListen)),
  Layer.launch,
  NodeRuntime.runMain()
);
