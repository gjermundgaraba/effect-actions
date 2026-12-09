import { Config } from "effect";

export const publicUrl = Config.String("PUBLIC_URL").pipe(
  Config.withDefault("http://127.0.0.1:3000")
);

export const adminUrl = Config.String("ADMIN_URL").pipe(
  Config.withDefault("http://127.0.0.1:3001")
);

const demoInspectorOrigin = "http://localhost:6274";

export const allowedOrigins = Config.all([
  publicUrl,
  Config.String("MCP_ORIGIN").pipe(Config.withDefault(demoInspectorOrigin)),
]).pipe(Config.map(([url, mcp]) => [new URL(url).origin, mcp]));
