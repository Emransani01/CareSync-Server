import { defineConfig } from "vitest/config";

export default defineConfig({
  // Vitest tests supply their own ephemeral configuration; never load project
  // .env files as a side effect of starting the test runner.
  envDir: false,
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
  },
});
