import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev proxy so the SPA can call relative /api URLs with no CORS and no cookie
// gymnastics — the auth cookie stays first-party.
const target = process.env.VITE_API_PROXY_TARGET || "http://localhost:8000";

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Charts are heavy and only some routes use them: their own chunk,
        // fetched with the first chart route and cached after.
        manualChunks: {
          recharts: ["recharts"],
          react: ["react", "react-dom", "react-router-dom"],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": { target, changeOrigin: true } },
  },
});
