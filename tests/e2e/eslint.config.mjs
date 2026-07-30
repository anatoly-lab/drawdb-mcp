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
  {
    ignores: ["dist/**", "node_modules/**", "fixtures/**"],
  },
);
