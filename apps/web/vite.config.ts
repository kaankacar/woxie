import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // The web app manifest and the service worker are static files in public/. The worker only
  // shows notifications and caches nothing (see public/sw.js).
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom", "three", "@stellar/stellar-sdk"],
    // A dependency of the wallets kit still imports the kit by its old npm name.
    alias: { "@creit.tech/stellar-wallets-kit": "@creit-tech/stellar-wallets-kit" },
  },
  optimizeDeps: {
    // Found only through lazy imports. Listing them stops a mid-session reload in development.
    include: ["three", "@react-three/fiber", "smart-account-kit", "@stellar/stellar-sdk", "buffer"],
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": "http://localhost:8787" },
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        spike: resolve(import.meta.dirname, "spike.html"),
      },
    },
  },
});
