import { defineConfig } from "vitest/config";

// The GUI has no component test suite. What IS unit-tested is the sync layer
// (src/sync/), which is deliberately framework-free — so the default `node`
// environment is enough and no jsdom/happy-dom dependency is pulled in.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.js"],
  },
});
