import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { bearer, jwt } from "better-auth/plugins";
import { Effect } from "effect";

import { Login } from "../identity/Identity.js";
import { NoteStore } from "../notes/store.js";

export const demoUrl = "http://localhost:3000";

export const mcpResource = `${demoUrl}/mcp`;

export const issuer = `${demoUrl}/api/auth`;

export const demoOptions = {
  baseURL: demoUrl,
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  emailAndPassword: { enabled: true },
  plugins: [
    bearer(),
    apiKey({
      apiKeyHeaders: Login.security.key.key,
      enableSessionForAPIKeys: true,
      rateLimit: { timeWindow: 60_000, maxRequests: 120 },
    }),
    jwt(),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["notes"],
      resources: [mcpResource],
      clientRegistrationDefaultResources: [mcpResource],
      customAccessTokenClaims: ({ user }) => ({ email: user?.email }),
    }),
  ],
} satisfies BetterAuthOptions;

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  Effect.gen(function* () {
    const run = yield* BetterAuth.callback<NoteStore>();
    const database = yield* BetterAuth.database;

    return betterAuth({
      ...demoOptions,
      database,
      databaseHooks: {
        user: {
          create: {
            after: run((user) =>
              NoteStore.use((store) =>
                Effect.asVoid(store.create(user.id, "Welcome"))
              )
            ),
          },
        },
      },
    });
  })
) {}
