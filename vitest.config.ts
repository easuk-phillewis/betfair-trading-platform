import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests cover logic only (strategy engine, matching, backtest maths).
// Pages are tested end to end with Playwright (see playwright.config.ts).
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "worker/**/*.test.ts"],
  },
});
