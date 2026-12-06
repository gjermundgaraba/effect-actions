import { apiKey } from "@better-auth/api-key";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import { bearer, testUtils } from "better-auth/plugins";
import { Effect } from "effect";

const demoOptions = {
  baseURL: "http://localhost:3000",
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  emailAndPassword: { enabled: true },
  plugins: [bearer(), apiKey({ enableSessionForAPIKeys: true }), testUtils()],
};

export const demoCookie = BetterAuth.sessionCookie({ options: demoOptions });

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  Effect.map(BetterAuth.database, (database) =>
    betterAuth({ ...demoOptions, database })
  )
) {}
