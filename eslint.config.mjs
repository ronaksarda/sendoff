import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The tool sources are one function each. The sandbox calls it, so it looks unused.
    ignores: ["dist/**", "node_modules/**", "src/selfRepair/tools/**"],
  },
);
