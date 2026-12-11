import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import type * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import type { JWTPayload } from "better-auth";
import { Effect } from "effect";

import type { Instance, Resolver } from "../better-auth/BetterAuth.js";

/**
 * What `accessToken` takes: the OAuth protected resource to publish, its authorization server
 * left to the instance. Its `resource` is also the audience a token must name.
 */
export type AccessTokenOptions = Omit<
  Authentication.ProtectedResource,
  "authorizationServers"
>;

/**
 * `BetterAuth.layer`'s `lookup` entry for a Bearer scheme taking OAuth access tokens the instance
 * issued for `resource`, through `jwt()` with `@better-auth/oauth-provider` or `@better-auth/mcp`:
 * `identity` takes the token's claims under that scheme's name, `sub` its user. Better Auth's
 * resource client verifies the token, with the issuer and keys it reads from the instance, its type
 * `at+jwt` and its audience `resource`, and the layer publishes the resource with the instance's
 * issuer for an OAuth client's discovery; `Service.routes` serves the issuer's metadata.
 *
 * **Gotchas**
 *
 * - Importing this module needs `@better-auth/oauth-provider` installed, which `@better-auth/mcp` depends on.
 * - The layer dies as it builds when a scope in `scopesSupported` is one the instance's `oauthProvider` does not list, or `openid`, or when the instance has no issuer to publish.
 * - A session cookie, a session token or an API key sent to its scheme is refused: give it as the Bearer scheme's entry, as `BetterAuth.LayerOptions.lookup` says, so the other schemes keep `getSession`.
 */
export const accessToken =
  (published: AccessTokenOptions) =>
  (
    auth: Instance & {
      readonly $context: Promise<{ readonly baseURL: string }>;
    }
  ): Effect.Effect<Resolver<JWTPayload, Authentication.ProtectedResource>> =>
    Effect.promise(async () => {
      const actions = oauthProviderResourceClient(auth).getActions();

      const metadata = await actions.getProtectedResourceMetadata({
        resource: published.resource,
        ...(published.scopesSupported === undefined
          ? {}
          : { scopes_supported: [...published.scopesSupported] }),
      });

      const [issuer] = metadata.authorization_servers ?? [];

      if (issuer === undefined) {
        throw new Error(
          `OAuth.accessToken found no issuer to publish for "${published.resource}": give the instance a baseURL, or jwt() an issuer`
        );
      }

      return {
        resolve: async (request) => ({
          response: await actions.verifyAccessTokenRequest(request, {
            verifyOptions: { audience: published.resource, typ: "at+jwt" },
          }),
        }),
        protectedResource: { ...published, authorizationServers: [issuer] },
      };
    });
