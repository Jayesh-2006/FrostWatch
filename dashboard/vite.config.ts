import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function simulatorRouteFallback(): Plugin {
  return {
    name: "frostwatch-simulator-route-fallback",
    apply: "build",
    closeBundle() {
      const distDir = path.resolve(__dirname, "dist");
      const rootIndex = path.join(distDir, "index.html");
      if (!fs.existsSync(rootIndex)) return;
      const simDir = path.join(distDir, "simulator");
      fs.mkdirSync(simDir, { recursive: true });
      fs.copyFileSync(rootIndex, path.join(simDir, "index.html"));
    },
  };
}

export default defineConfig({
  plugins: [react(), simulatorRouteFallback()],
  server: {
    port: 5174,
    strictPort: true,
  },
});
