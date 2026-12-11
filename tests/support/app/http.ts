import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import { Layer } from "effect";

import { authenticate } from "./authentication.js";
import { Http } from "./binding.js";
import { double, status, userActions } from "./handlers.js";

export const layer = ActionHttp.layer(Http, [status, userActions, double]).pipe(
  Layer.provide(authenticate)
);
