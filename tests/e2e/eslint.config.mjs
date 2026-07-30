// Mirrors apps/backend/eslint.config.mjs (the repo's TypeScript-app config),
// with the jest globals added: everything here is either a Jest spec or the
// Node-side harness that boots the container for one.
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-plugin-prettier";
import prettierConfig from "eslint-config-prettier";
import globals from "globals";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  prettierConfig,
  {
    files: ["**/*.ts"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.jest,
      },
    },
    plugins: {
      prettier,
    },
    rules: {
      "prettier/prettier": "error",
      // The harness's `try { cleanup() } catch {}` idiom: teardown is
      // best-effort by design (the process may already be gone), and there is
      // nothing to do with the error. The other workspaces don't need this
      // option because they have no empty catches.
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  // TYPE-AWARE LINTING, for two rules and two rules only.
  //
  // This suite is ~300 `await callTool(...)` sites plus Playwright calls, and
  // the one mistake that costs it its meaning is a promise nobody waits on: a
  // dropped `await` makes an assertion run against a value that has not arrived
  // (or run at all after the test ended) and the test PASSES. Only these two
  // rules catch that, and only with the type checker wired up — hence
  // `projectService`, which resolves every linted file through
  // `tsconfig.json`'s `include: ["**/*.ts"]`.
  //
  // Not `recommended-type-checked` wholesale: that adds ~25 further rules with
  // no bearing on this failure mode, and this config deliberately mirrors
  // `apps/backend/eslint.config.mjs` otherwise.
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  {
    ignores: ["dist/**", "node_modules/**", "fixtures/**"],
  },
);
