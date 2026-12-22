import { ConfigProvider, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Dns } from "effect/net";

import { memory } from "../../src/memory.js";

const unreached = async () => new Response(null, { status: 503 });

export const reachedAtLocalhost = ConfigProvider.layer(
  ConfigProvider.fromEnvRecord({
    PUBLIC_URL: "http://localhost",
    ADMIN_URL: "http://localhost",
  })
);

export const services = (
  subscriber: (request: Request) => Promise<Response> = unreached
) =>
  Layer.mergeAll(
    memory,
    Layer.succeed(
      FetchHttpClient.Fetch,
      async (input, init) => await subscriber(new Request(input, init))
    ),
    reachedAtLocalhost,
    Dns.layerStatic({ hosts: { "hooks.example.com": ["93.184.216.34"] } })
  );
