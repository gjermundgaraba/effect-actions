import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { ConfigProvider, Layer } from "effect";
import { Dns } from "effect/net";

import { memory } from "../../src/memory.js";

const unreached = async () => new Response(null, { status: 503 });

export const reachedAtLocalhost = ConfigProvider.layer(
  ConfigProvider.fromEnvRecord({
    PUBLIC_URL: "http://localhost",
    ADMIN_URL: "http://localhost",
  })
);

export const services = (subscribers = Testing.layer(unreached)) =>
  Layer.mergeAll(
    memory,
    subscribers,
    reachedAtLocalhost,
    Dns.layerStatic({ hosts: { "hooks.example.com": ["93.184.216.34"] } })
  );
