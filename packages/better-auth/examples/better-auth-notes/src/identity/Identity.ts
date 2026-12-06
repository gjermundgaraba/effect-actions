import * as Contract from "@gjermundgaraba/effect-actions-better-auth/Contract";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Context, Schema } from "effect";

export interface User {
  readonly id: string;
  readonly email: string;
}

export class CurrentUser extends Context.Service<CurrentUser, User>()(
  "better-auth-notes/CurrentUser"
) {}

export const loginFor = (cookie?: string) =>
  Authentication.make("better-auth-notes.Login", CurrentUser, {
    security: Contract.credentials({ cookie }),
    error: Contract.Unavailable,
    principal: (user) => user.id,
  });

export const Login = loginFor();

export const McpLogin = Authentication.make(
  "better-auth-notes.McpLogin",
  CurrentUser,
  {
    security: Contract.credentials({ cookie: false, apiKeyHeader: false }),
    error: Contract.Unavailable,
    principal: (user) => user.id,
  }
);

export const WhoAmI = Action.make("whoAmI", {
  description: "Show who the session belongs to.",
  success: { id: Schema.String, email: Schema.String },
  readOnly: true,
  caller: CurrentUser,
});
