import * as ActionEntity from "@gjermundgaraba/effect-actions/ActionEntity";

import { Carts, ItemAdded } from "./cart/Cart.js";
import { Login } from "./identity/Identity.js";

export const Cart = ActionEntity.make("Cart", [...Carts, ItemAdded], {
  authentication: Login,
  key: ({ cart }) => cart,
});
