import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Auth } from "./auth.js";
import { Login } from "./Identity.js";

export const authenticate = BetterAuth.layer(Login, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
