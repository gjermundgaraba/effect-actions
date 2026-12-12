/// <reference types="node" />

import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as AuthTesting from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { betterAuth } from "better-auth";
import { Context, Effect } from "effect";
import { HttpApiSecurity } from "effect/http-api";

class User extends Context.Service<User, string>()("consumer/User") {
  static principal(user: string) {
    return user;
  }
}

const Login = Authentication.make("consumer.BetterAuth", User, {
  security: { bearer: HttpApiSecurity.bearer },
});

class Auth extends BetterAuth.Service<Auth>()(
  "consumer/Auth",
  betterAuth({
    baseURL: "http://localhost:3000",
    secret: "a-consumer-secret-of-at-least-32-characters",
  })
) {}

export const authenticate = BetterAuth.layer(
  Login,
  Auth,
  ({ found: { user } }) => Effect.succeed(user.id)
);

export const signedIn = AuthTesting.signedIn(Auth, {
  email: "ada@example.com",
});

export const authenticateMcp = BetterAuth.layer(
  Login,
  Auth,
  ({ found }) => Effect.succeed(found.sub ?? ""),
  {
    lookup: {
      bearer: OAuth.accessToken({ resource: "http://localhost:3000/mcp" }),
    },
  }
);
