import { defineConfig } from "vitest/config";

// The runner looks for tests in test/ only, and in watch mode its file watcher
// skips samples/, so neither ever reads the real photos kept there. Start it
// with npm test, which goes through scripts/vitest.mjs (see the note there
// about Windows drive letters). test/global-setup.ts builds dist/ first.
export default defineConfig({
  server: {
    watch: {
      ignored: ["**/samples/**"],
    },
  },
  test: {
    dir: "test",
    include: ["**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    environment: "node",
    testTimeout: 30_000,
  },
});
