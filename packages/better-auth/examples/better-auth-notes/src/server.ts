import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";

import { Auth } from "./identity/auth.js";
import { NoteStore } from "./notes/store.js";
import { routes } from "./routes.js";

const demoListen = { host: "127.0.0.1", port: 3000 };

HttpRouter.serve(routes).pipe(
  Layer.provide(Auth.layer),
  Layer.provide(NoteStore.layerMemory),
  Layer.provide(NodeHttpServer.layer(createServer, demoListen)),
  Layer.launch,
  NodeRuntime.runMain()
);
