/// <reference types="node" />

import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as OAuth from "@gjermundgaraba/effect-actions-better-auth/OAuth";
import * as AuthTesting from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { betterAuth } from "better-auth";
import { Context, Effect } from "effect";
import { HttpApiSecurity } from "effect/http-api";

class User extends Context.Service<User, string>()("consumer/User") {}

const Login = Authentication.make("consumer.BetterAuth", User, {
  security: { bearer: HttpApiSecurity.bearer },
  principal: (user) => user,
});

class Auth extends BetterAuth.Service<Auth>()(
  "consumer/Auth",
  betterAuth({
    baseURL: "http://localhost:3000",
    secret: "a-consumer-secret-of-at-least-32-characters",
  })
) {}

export const authenticate = BetterAuth.layer(Login, Auth, ({ user }) =>
  Effect.succeed(user.id)
);

export const signedIn = AuthTesting.signedIn(Auth, {
  email: "ada@example.com",
});

export const authenticateMcp = BetterAuth.layer(
  Login,
  Auth,
  ({ sub }) => Effect.succeed(sub ?? ""),
  { lookup: OAuth.accessToken({ resource: "http://localhost:3000/mcp" }) }
);
