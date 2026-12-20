import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";

import {
  ListRooms,
  MessageChanged,
  MessagePosted,
  Messages,
} from "./chat/Chat.js";
import { Login } from "./identity/Identity.js";

export const Rpc = ActionRpc.make(
  [ListRooms, ...Messages, MessagePosted, MessageChanged],
  {
    authentication: Login,
  }
);
