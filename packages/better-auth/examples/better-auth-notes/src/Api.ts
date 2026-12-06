import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";

import { Login, WhoAmI } from "./identity/Identity.js";
import { Notes } from "./notes/Notes.js";

export const httpOf = (login: typeof Login) =>
  ActionHttp.make([...Notes, WhoAmI], { authentication: login });

export const Http = httpOf(Login);
