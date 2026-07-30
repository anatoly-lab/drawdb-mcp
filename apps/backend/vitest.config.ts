import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

// The backend needs a config (diagram-core runs on vitest's defaults) for two
// reasons: the Nest logger has to be muted before any suite runs, and
// `experimentalDecorators` must be on for esbuild to accept `@Injectable()`.
//
// `emitDecoratorMetadata` is NOT supported by esbuild and is deliberately not
// requested: the tests construct the services directly with a store fake
// rather than booting a Nest container, so no DI metadata is needed.
//
// KNOWN, ACCEPTED GAP: because no container is booted, the Nest WIRING is not
// covered by these tests — the module's provider bindings, the
// `@Inject(DIAGRAM_STATE_STORE)` token and the `@Optional()` fallback for
// DIAGRAM_CORE_DEPS are validated at BOOT only (a mis-wire fails
// `AppModule` startup loudly, and the e2e suite boots the real app). That is
// the trade for keeping the unit suite free of `@nestjs/testing`, reflect-
// metadata and a container per test. If the module ever grows conditional or
// async providers, revisit — that logic would need a real `Test.createTestingModule`.
export default defineConfig({
  // `@/*` -> `src/*`, mirroring the `paths` in tsconfig.json. Needed the moment
  // a test imports a file that uses the alias (the MCP tools all do, e.g.
  // `@/diagram-state`); vitest does not read tsconfig paths on its own, and the
  // services in `src/diagram-state` only avoided this by importing relatively.
  resolve: {
    alias: {
      // `__dirname`, not `import.meta.url`: this file is type-checked as part
      // of the backend's CommonJS project (TS1470 otherwise).
      "@": resolve(__dirname, "src"),
      "@test": resolve(__dirname, "test"),
    },
  },
  esbuild: {
    tsconfigRaw: {
      compilerOptions: {
        experimentalDecorators: true,
      },
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
