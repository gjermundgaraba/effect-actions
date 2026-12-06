import { apiKey } from "@better-auth/api-key";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer, testUtils } from "better-auth/plugins";

export const demoAuth = betterAuth({
  baseURL: "http://localhost:3000",
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  database: memoryAdapter({
    user: [],
    session: [],
    account: [],
    verification: [],
    apikey: [],
  }),
  emailAndPassword: { enabled: true },
  plugins: [bearer(), apiKey({ enableSessionForAPIKeys: true }), testUtils()],
});

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  demoAuth
) {}
