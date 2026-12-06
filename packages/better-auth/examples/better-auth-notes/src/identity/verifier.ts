import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { Effect } from "effect";

import { Auth, demoOptions } from "./auth.js";
import { loginFor } from "./Identity.js";

export const ServedLogin = loginFor(
  BetterAuth.sessionCookie({ options: demoOptions })
);

export const authenticate = BetterAuth.layer(ServedLogin, Auth, ({ user }) =>
  Effect.succeed({ id: user.id, email: user.email })
);
