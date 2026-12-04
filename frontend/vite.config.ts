import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api/applications": process.env.APPLICATIONS_API_TARGET ?? "http://localhost:3000",
    },
  },
});
