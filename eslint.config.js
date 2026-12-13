import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/*.worklet.js",
      "apps/web/public/worklets/**",
      // Rust / Tauri build output (generated JS assets live here)
      "**/target/**",
      "**/gen/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["packages/core/**/*.{ts,tsx}"],
    languageOptions: {
      globals: {},
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "window",
          message: "packages/core must stay free of DOM globals",
        },
        {
          name: "document",
          message: "packages/core must stay free of DOM globals",
        },
        {
          name: "process",
          message: "packages/core must stay free of Node globals",
        },
        {
          name: "Buffer",
          message: "packages/core must stay free of Node globals",
        },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    files: [
      "apps/server/**/*.{ts,tsx}",
      "apps/server/scripts/**/*.ts",
      "scripts/**/*.ts",
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
);
