import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";

import { Carts, ItemAdded } from "./cart/Cart.js";
import { Login } from "./identity/Identity.js";

export const CartHttp = ActionHttp.make([...Carts, ItemAdded], {
  prefix: "/api",
  authentication: Login,
});
