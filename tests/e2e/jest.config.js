/** @type {import('jest').Config} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/specs/**/*.e2e-spec.ts"],
  transform: {
    "^.+\\.tsx?$": ["ts-jest", { tsconfig: "./tsconfig.json" }],
  },
  globalSetup: "./setup/global-setup.ts",
  globalTeardown: "./setup/global-teardown.ts",
  // Closes the worker's shared MCP client. It has to run in the WORKER, so it
  // cannot live in `globalTeardown` — see the file for the full reason.
  setupFilesAfterEnv: ["./setup/mcp-client-lifecycle.ts"],
  // ONE WORKER, DELIBERATELY: a second GUI connection kicks the browser keeper
  // with close code 4005 and every spec after it runs blind.
  maxWorkers: 1,
  // Unchanged even though MCP calls are now milliseconds rather than seconds.
  // The tests this ceiling actually protects are the UI-driven ones in
  // `sync.e2e-spec.ts`, which spend their time in 30s Playwright waits and
  // reconnect backoff — nothing an MCP call's cost ever contributed to. A
  // timeout only costs a passing run nothing, so lowering it would buy no speed
  // and only add flakiness on a loaded CI box.
  testTimeout: 60000,
  verbose: true,
  bail: false,
};
