import * as BetterAuth from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";
import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as AuthTesting from "@gjermundgaraba/effect-actions-better-auth/Testing";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { Context, Effect } from "effect";

class User extends Context.Service<User, string>()("consumer/User") {}

const Login = Authentication.make("consumer.BetterAuth", User, {
  security: Contract.credentials(),
  principal: (user) => user,
});

class Auth extends BetterAuth.Service<Auth>()(
  "consumer/Auth",
  betterAuth({
    baseURL: "http://localhost:3000",
    secret: "a-consumer-secret-of-at-least-32-characters",
    plugins: [testUtils()],
  })
) {}

export const authenticate = BetterAuth.layer(Login, Auth, ({ user }) =>
  Effect.succeed(user.id)
);

export const signedIn = AuthTesting.signedIn(Auth, {
  email: "ada@example.com",
});
