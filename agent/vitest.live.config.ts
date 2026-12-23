import { defineConfig } from "vitest/config";

/** Real-model drills (npm run test:live). Never part of `npm test`. Runs serially. */
export default defineConfig({
  test: {
    include: ["test/live/**/*.live.ts"],
    testTimeout: 6 * 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
