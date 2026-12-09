import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import type * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import type { JWTPayload } from "better-auth";

import type { Instance, LayerOptions } from "../better-auth/BetterAuth.js";

/** What `accessToken` takes. */
export interface AccessTokenOptions {
  /** The resource the token must be issued for, its `aud`, and the one published: the endpoint's public URL. */
  readonly resource: string;
  /** Every scope the resource accepts, published as `scopesSupported`: each one the instance's `oauthProvider` lists. */
  readonly scopes?: readonly string[] | undefined;
}

/**
 * `BetterAuth.layer`'s options for an endpoint signing in with OAuth access tokens the instance
 * issued for `resource`, through `jwt()` with `@better-auth/oauth-provider` or `@better-auth/mcp`,
 * in place of a session: `identity` takes the token's claims, `sub` its user. Better Auth's resource
 * client verifies the token, with the issuer and keys it reads from the instance, its type `at+jwt`
 * and its audience `resource`, and the provider publishes `resource` with the instance's issuer for
 * an MCP client's discovery; `Service.routes` serves the issuer's metadata.
 *
 * **Gotchas**
 *
 * - Importing this module needs `@better-auth/oauth-provider` installed, which `@better-auth/mcp` depends on.
 * - A session cookie, a session token or an API key is refused: serve the endpoint signing in with OAuth, such as an MCP endpoint, with a descriptor of its own.
 */
export const accessToken = ({
  resource,
  scopes,
}: AccessTokenOptions): LayerOptions<
  Instance & { readonly $context: Promise<{ readonly baseURL: string }> },
  JWTPayload,
  Authentication.ProtectedResource
> => ({
  lookup: async (auth) => {
    const actions = oauthProviderResourceClient(auth).getActions();
    const metadata = await actions.getProtectedResourceMetadata({ resource });
    const [issuer, ...others] = metadata.authorization_servers ?? [];

    if (issuer === undefined) {
      throw new Error(
        `OAuth.accessToken found no issuer for "${resource}": give the instance a baseURL, or jwt() an issuer`
      );
    }

    return {
      lookup: async (request) => ({
        response: await actions.verifyAccessTokenRequest(request, {
          verifyOptions: { audience: resource, typ: "at+jwt" },
        }),
      }),
      protectedResource: {
        resource,
        authorizationServers: [issuer, ...others],
        ...(scopes === undefined ? {} : { scopesSupported: scopes }),
      },
    };
  },
});
