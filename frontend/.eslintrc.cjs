module.exports = {
  root: true,
  env: {
    browser: true,
    es2022: true,
  },
  parser: "@typescript-eslint/parser",
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    ecmaFeatures: {
      jsx: true,
    },
  },
  plugins: ["@typescript-eslint", "react-hooks"],
  extends: ["eslint:recommended", "plugin:@typescript-eslint/recommended", "plugin:react-hooks/recommended"],
  rules: {
    "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
  },
  overrides: [
    {
      // Upstream Kokonutui component, installed verbatim from the registry
      // payload. Its hook dependency arrays are deliberately partial (the
      // upstream source annotates them for Biome); exhaustive-deps would
      // rewrite upstream behaviour, so it stays off for this file only.
      files: ["src/components/kokonutui/profile-dropdown.tsx"],
      rules: {
        "react-hooks/exhaustive-deps": "off",
      },
    },
  ],
};
