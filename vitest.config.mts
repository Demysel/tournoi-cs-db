import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    include: ["src/**/*.test.ts", "tests/db/**/*.test.ts"],
    environment: "node",
    fileParallelism: false, // les tests base de données partagent la pile locale
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
