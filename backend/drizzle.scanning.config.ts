import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/scanning-schema.ts",
  out: "./scanning-migrations",
});
