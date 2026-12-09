import { tmpdir } from "node:os";
import path from "node:path";

import { Config, Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";

import { TaskStore } from "../tasks/store.js";

export const demoTasksFile = Layer.unwrap(
  Effect.map(
    Config.String("ASSISTANT_TASKS").pipe(
      Config.withDefault(path.join(tmpdir(), "assistant-tasks"))
    ),
    (directory) =>
      TaskStore.layer.pipe(
        Layer.provide(Layer.orDie(KeyValueStore.layerFileSystem(directory)))
      )
  )
);
