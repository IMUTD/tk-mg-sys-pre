import { resolve } from "node:path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

const apiProxyEnvironmentVariable = "VITE_API_PROXY"

// biome-ignore lint/style/noDefaultExport: Vite requires a default config export.
export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (!id.includes("node_modules")) return undefined
          if (id.includes("@ant-design/pro-components")) return "vendor-pro"
          if (id.includes("/antd/") || id.includes("@rc-component") || id.includes("@ant-design"))
            return "vendor-antd"
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("react-router"))
            return "vendor-react"
          if (id.includes("@tanstack/") || id.includes("/zod/") || id.includes("/ky/"))
            return "vendor-data"
          return undefined
        },
      },
    },
  },
  plugins: [react()],
  server: {
    proxy: {
      "/api": {
        changeOrigin: false,
        target: process.env[apiProxyEnvironmentVariable] ?? "http://127.0.0.1:3000",
      },
    },
  },
  test: {
    environment: "jsdom",
    exclude: ["**/node_modules/**", "e2e/**"],
    fileParallelism: true,
    globals: true,
    maxWorkers: 2,
    setupFiles: [resolve(import.meta.dirname, "src/test/setup.ts")],
    testTimeout: 15000,
  },
})
