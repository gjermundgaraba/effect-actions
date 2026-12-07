import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Context, Schema } from "effect";
import { HttpApiSecurity } from "effect/http-api";

export interface User {
  readonly id: string;
  readonly email: string;
}

export class CurrentUser extends Context.Service<CurrentUser, User>()(
  "better-auth-notes/CurrentUser"
) {}

export const loginFor = (cookie = "better-auth.session_token") =>
  Authentication.make("better-auth-notes.Login", CurrentUser, {
    security: {
      session: HttpApiSecurity.apiKey({ in: "cookie", key: cookie }),
      token: HttpApiSecurity.bearer,
      key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
    },
    principal: (user) => user.id,
  });

export const Login = loginFor();

export const McpLogin = Authentication.make(
  "better-auth-notes.McpLogin",
  CurrentUser,
  {
    security: HttpApiSecurity.bearer,
    principal: (user) => user.id,
  }
);

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});
