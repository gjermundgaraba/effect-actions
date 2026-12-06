import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Auth, demoCookie } from "./auth.js";
import { loginFor } from "./Identity.js";

export const ServedLogin = loginFor(demoCookie);

export const authenticate = BetterAuth.layer(ServedLogin, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
