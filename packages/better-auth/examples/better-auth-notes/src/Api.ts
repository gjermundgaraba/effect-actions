import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";

import { Login, WhoAmI } from "./identity/Identity.js";
import { Notes } from "./notes/Notes.js";

export const Http = ActionHttp.make([...Notes, WhoAmI], {
  authentication: Login,
});
