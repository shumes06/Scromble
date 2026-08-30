import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const apiTarget = process.env.VITE_API_TARGET ?? 'http://localhost:3000'

// Mirrors infra/nginx/chat.conf. The app and the API share one origin so that session
// cookies stay scoped to the `chat.` host (security invariant 6).
export default defineConfig({
  plugins: [react(), tailwind()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/health': apiTarget,
      '/api': apiTarget,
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
      // No signup. Proxied so dev 404s exactly like nginx does (invariant 1).
      '/signup': apiTarget,
      '/socket.io': { target: apiTarget, ws: true },
    },
  },
})
