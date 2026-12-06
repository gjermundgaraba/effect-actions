import { defineConfig } from "vite-plus";

import { pack } from "../../tools/pack.ts";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "examples/**/*.test.ts"],
    name: "effect-actions-better-auth",
  },
  pack: pack("tsconfig.build.json"),
});
