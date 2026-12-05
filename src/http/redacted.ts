import { Function, Match } from "effect";
import type { HttpApi } from "effect/http-api";

import type { Any as Authentication } from "../authentication/provider.js";

export const credentialNames = (
  authentication: Authentication | undefined
): HttpApi.RedactedNames["Service"] =>
  authentication === undefined
    ? {}
    : Match.value(authentication.security).pipe(
        Match.tag("ApiKey", ({ in: placement, key }) =>
          Match.value(placement).pipe(
            Match.when("query", () => ({ query: [key] })),
            Match.when("header", () => ({ headers: [key] })),
            Match.when("cookie", Function.constant({})),
            Match.exhaustive
          )
        ),
        Match.tag("Http", "Basic", Function.constant({})),
        Match.exhaustive
      );
