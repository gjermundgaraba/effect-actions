import { Predicate } from "effect";
import type { HttpApi } from "effect/http-api";

import { schemesOf } from "../authentication/provider.js";
import type { Any as Authentication } from "../authentication/provider.js";

export const credentialNames = (
  authentication: Authentication | undefined
): HttpApi.RedactedNames["Service"] => {
  const keys = (authentication === undefined ? [] : schemesOf(authentication))
    .map(({ security }) => security)
    .filter((security) => Predicate.isTagged(security, "ApiKey"));

  return {
    query: keys.filter(({ in: at }) => at === "query").map(({ key }) => key),
    headers: keys.filter(({ in: at }) => at === "header").map(({ key }) => key),
  };
};
