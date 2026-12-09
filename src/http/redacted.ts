import { Predicate } from "effect";
import type { HttpApi } from "effect/http-api";

import type { Any as Authentication } from "../authentication/provider.js";

export const credentialNames = (
  authentication: Pick<Authentication, "security"> | undefined
): HttpApi.RedactedNames["Service"] => {
  const keys = Object.values(authentication?.security ?? {}).filter(
    (security) => Predicate.isTagged(security, "ApiKey")
  );

  return {
    query: keys.filter(({ in: at }) => at === "query").map(({ key }) => key),
    headers: keys.filter(({ in: at }) => at === "header").map(({ key }) => key),
  };
};
