import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer, jwt, testUtils } from "better-auth/plugins";
import { Effect } from "effect";

import { NoteStore } from "../notes/store.js";

export const demoUrl = "http://localhost:3000";

export const mcpResource = `${demoUrl}/mcp`;

export const issuer = `${demoUrl}/api/auth`;

export const demoOptions = {
  baseURL: demoUrl,
  secret: "a-demo-secret-that-a-deployment-reads-from-config",
  database: memoryAdapter({
    user: [],
    session: [],
    account: [],
    verification: [],
    apikey: [],
    jwks: [],
    oauthClient: [],
    oauthAccessToken: [],
    oauthRefreshToken: [],
    oauthConsent: [],
    oauthResource: [],
    oauthClientResource: [],
  }),
  emailAndPassword: { enabled: true },
  plugins: [
    bearer(),
    apiKey({ enableSessionForAPIKeys: true }),
    jwt(),
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["notes"],
      resources: [mcpResource],
      clientRegistrationDefaultResources: [mcpResource],
      customAccessTokenClaims: ({ user }) => ({ email: user?.email }),
    }),
    testUtils(),
  ],
} satisfies BetterAuthOptions;

export class Auth extends BetterAuth.Service<Auth>()(
  "better-auth-notes/Auth",
  Effect.gen(function* () {
    const run = yield* BetterAuth.callback<NoteStore>();

    return betterAuth({
      ...demoOptions,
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
