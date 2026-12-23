// `npm run test:gate`: the content gate through its real CLI (tests/gate). Separate
// from the unit tests (vitest.config.ts, src/**) because each case spawns the CLI.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./src/", import.meta.url)),
      "server-only": fileURLToPath(new URL("./src/lib/content/__tests__/server-only-stub.ts", import.meta.url)),
    },
  },
  test: { environment: "node", include: ["tests/gate/**/*.test.ts"], testTimeout: 60_000 },
});
