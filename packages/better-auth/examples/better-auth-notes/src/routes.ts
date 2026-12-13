import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import { Layer } from "effect";

import { Http } from "./Api.js";
import { identity } from "./identity/handlers.js";
import { Login } from "./identity/Identity.js";
import { notes } from "./notes/handlers.js";
import { Auth } from "./platform/better-auth.js";
import { authenticate } from "./platform/login.js";

const implementations = [notes, identity];

export const routes = Layer.mergeAll(
  ActionHttp.layer(Http, implementations),
  ActionMcp.layerHttp(implementations, {
    name: "better-auth-notes",
    version: "1.0.0",
    authentication: Login,
  }),
  Auth.routesFor({
    signUpEmail: true,
    signInEmail: true,
    signOut: true,
    getSession: true,
    getJwks: true,
    oauth2Authorize: true,
    oauth2Token: true,
    oauth2Consent: true,
    oauth2Introspect: true,
    oauth2Revoke: true,
  })
).pipe(Layer.provide(authenticate));
