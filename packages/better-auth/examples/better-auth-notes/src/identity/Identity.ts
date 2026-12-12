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
) {
  static principal(user: User) {
    return user.id;
  }
}

export const Login = Authentication.make(
  "better-auth-notes.Login",
  CurrentUser,
  {
    security: {
      session: HttpApiSecurity.apiKey({
        in: "cookie",
        key: "better-auth.session_token",
      }),
      bearer: HttpApiSecurity.bearer,
      key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
    },
  }
);

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});
