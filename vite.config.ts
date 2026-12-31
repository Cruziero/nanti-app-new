import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  vite: {
    define: {
      __NANTI_BUILD_SCOPE__: JSON.stringify(process.env["VERCEL_ENV"] || ""),
      __NANTI_PRODUCTION_REF__: JSON.stringify(process.env["NANTI_PRODUCTION_REF"] || ""),
    },
  },
  tanstackStart: {
    server: { entry: "server" },
  },
  nitro: {
    preset: "vercel",
  },
});
