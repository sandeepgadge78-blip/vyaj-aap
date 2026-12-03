import globals from "globals";

export default [
  { ignores: ["node_modules/**", "dist/**", "**/node_modules/**"] },
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.serviceworker,
        ...globals.node,
        firebase: "readonly",
        Tesseract: "readonly"
      }
    },
    rules: {
      "no-undef": "error",
      "no-redeclare": "error",
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-func-assign": "error"
    }
  }
];
