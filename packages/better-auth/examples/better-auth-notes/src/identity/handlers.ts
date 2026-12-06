import * as Action from "@gjermundgaraba/effect-actions/Action";

import { CurrentUser, WhoAmI } from "./Identity.js";

export const identity = Action.implement(
  WhoAmI,
  () => CurrentUser.useSync(({ id, email }) => ({ id, email })),
  { authorize: Action.allowAll }
);
