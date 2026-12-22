import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { Dns } from "effect/net";

import { checkedHost } from "./address.js";

export interface CallbackPolicy {
  readonly allowedCallbacks: readonly URL[];
  readonly dns: Dns.Dns["Service"] | undefined;
}

export const trusted = (url: URL, prefixes: readonly URL[]) =>
  prefixes.some(
    ({ origin, pathname }) =>
      url.origin === origin &&
      (url.pathname === pathname ||
        url.pathname.startsWith(
          pathname.endsWith("/") ? pathname : `${pathname}/`
        ))
  );

export const makeClient = ({ allowedCallbacks, dns }: CallbackPolicy) =>
  Effect.gen(function* () {
    const built = yield* Effect.context();

    const overridingTheSubscribeRequests = Context.empty().pipe(
      Context.add(
        FetchHttpClient.Fetch,
        Context.getOrUndefined(built, FetchHttpClient.Fetch) ??
          (async (input, init) => await globalThis.fetch(input, init))
      ),
      Context.add(FetchHttpClient.RequestInit, {
        ...Context.getOrUndefined(built, FetchHttpClient.RequestInit),
        redirect: "manual",
      }),
      Context.add(HttpClient.TracerPropagationEnabled, false)
    );

    return (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequestEffect((request) => {
        const url = new URL(request.url);

        return trusted(url, allowedCallbacks)
          ? Effect.succeed(request)
          : Effect.as(checkedHost(url, dns), request);
      }),
      HttpClient.transformResponse(
        Effect.provideContext(overridingTheSubscribeRequests)
      )
    );
  }).pipe(Effect.provide(Layer.fresh(FetchHttpClient.layer)));
