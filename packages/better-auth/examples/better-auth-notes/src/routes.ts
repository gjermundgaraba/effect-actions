import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import { Layer } from "effect";

import { httpOf } from "./Api.js";
import { Auth } from "./identity/auth.js";
import { identity } from "./identity/handlers.js";
import { McpLogin } from "./identity/Identity.js";
import { authenticateMcp, authorizationServer } from "./identity/mcp.js";
import { authenticate, ServedLogin } from "./identity/verifier.js";
import { notes } from "./notes/handlers.js";

const implementations = [notes, identity];

export const routes = Layer.mergeAll(
  ActionHttp.layer(httpOf(ServedLogin), implementations),
  ActionMcp.layerHttp(implementations, {
    name: "better-auth-notes",
    version: "1.0.0",
    authentication: McpLogin,
  }),
  Auth.routes(),
  authorizationServer
).pipe(Layer.provide([authenticate, authenticateMcp]));
