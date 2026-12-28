import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll("\\", "/");
          if (!normalized.includes("/node_modules/")) return undefined;
          if (normalized.includes("/@coderline/alphatab/")) return "vendor-alphatab";
          if (
            normalized.includes("/react/") ||
            normalized.includes("/react-dom/") ||
            normalized.includes("/scheduler/")
          ) {
            return "vendor-react";
          }
          if (normalized.includes("/radix-ui/") || normalized.includes("/@radix-ui/")) {
            return "vendor-radix";
          }
          if (normalized.includes("/lucide-react/")) return "vendor-icons";
          return undefined;
        },
      },
    },
  },
});
