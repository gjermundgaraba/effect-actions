import { Layer } from "effect";

import { layer as http } from "./http.js";
import { layer as mcp } from "./mcp.js";
import { Users } from "./users.js";

export const layer = Layer.mergeAll(http, mcp).pipe(
  Layer.provide(Users.layerMemory)
);
