import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: "es2022",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              priority: 30,
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
            {
              name: "vendor-router",
              priority: 20,
              test: /[\\/]node_modules[\\/]react-router/,
            },
            {
              name: "vendor-query",
              priority: 20,
              test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
            },
            {
              name: "vendor-clerk",
              priority: 10,
              test: /[\\/]node_modules[\\/]@clerk[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8000",
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/test-setup.ts",
  },
});
