import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Login } from "../identity/Identity.js";
import { Auth } from "./better-auth.js";

export const authenticate = BetterAuth.layer(Login, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
