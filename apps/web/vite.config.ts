import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const apiTarget = process.env.VITE_API_TARGET ?? 'http://localhost:3000'

/**
 * Vite refuses a Host header it does not recognise. `scripts/e2e-tunnel.sh` puts the
 * dev server behind a Cloudflare quick tunnel, which arrives with its own hostname —
 * naming it here is what lets the realtime tests run through the real edge. Empty in
 * ordinary development, and irrelevant in production, where nginx serves the build.
 */
const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean)

// Mirrors infra/nginx/chat.conf. The app and the API share one origin so that session
// cookies stay scoped to the `chat.` host (security invariant 6).
export default defineConfig({
  plugins: [react(), tailwind()],
  server: {
    host: true,
    port: 5173,
    allowedHosts,
    proxy: {
      '/health': apiTarget,
      '/api': apiTarget,
      // Attachments and custom emoji are served by the API, not by the SPA. Without
      // these the dev server answers an <img> with index.html and every picture is
      // silently blank.
      '/files': apiTarget,
      '/emoji': apiTarget,
      // No signup. Proxied so dev 404s exactly like nginx does (invariant 1).
      '/signup': apiTarget,
      '/socket.io': { target: apiTarget, ws: true },
    },
  },
  preview: {
    host: true,
    port: 5173,
    proxy: {
      '/health': apiTarget,
      '/api': apiTarget,
      // Attachments and custom emoji are served by the API, not by the SPA. Without
      // these the dev server answers an <img> with index.html and every picture is
      // silently blank.
      '/files': apiTarget,
      '/emoji': apiTarget,
      // No signup. Proxied so dev 404s exactly like nginx does (invariant 1).
      '/signup': apiTarget,
      '/socket.io': { target: apiTarget, ws: true },
    },
  },
})
