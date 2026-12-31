import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // The CSP's img-src/font-src allow no data:, so an inlined small icon or font would
  // work under the dev server (no CSP) and break in prod.
  build: { assetsInlineLimit: 0 },
  server: {
    // Same-origin in dev, matching prod (where the API serves the built frontend
    // itself): the Steam sign-in session cookie is SameSite=Lax, which a cross-site
    // XHR from :5173 to :8000 would never carry back.
    proxy: {
      '/auth': 'http://127.0.0.1:8000',
      '/cosmetics': 'http://127.0.0.1:8000',
      '/equip-conflicts': 'http://127.0.0.1:8000',
      '/equip-regions': 'http://127.0.0.1:8000',
      '/lore': 'http://127.0.0.1:8000',
      '/chat': 'http://127.0.0.1:8000',
      '/loadout': 'http://127.0.0.1:8000',
      '/healthz': 'http://127.0.0.1:8000',
      // Trailing slash: keys match as a plain prefix, and a bare '/me' also takes /medic.
      '/me/': 'http://127.0.0.1:8000',
      // Trailing slash again: a bare '/og' also takes the static /og-image.png.
      '/og/': 'http://127.0.0.1:8000',
      // Generated from the catalog by the API.
      '/sitemap.xml': 'http://127.0.0.1:8000',
    },
  },
})
