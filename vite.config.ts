import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

/**
 * Prevents the main hashed application stylesheet from blocking first paint of
 * the static `#app-boot` cold-start overlay. `public/theme-boot.js` flips the
 * link to `media="all"` as soon as it loads (and `main.tsx` waits for it before
 * mounting React so the app never renders unstyled or shifts layout).
 */
function nonBlockingAppStylesheet(): Plugin {
  return {
    name: 'monexus-non-blocking-app-css',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace(
        /<link rel="stylesheet"([^>]*href="\/assets\/[^"]+\.css"[^>]*)>/g,
        '<link rel="stylesheet" media="print" data-monexus-app-css$1><noscript><link rel="stylesheet"$1></noscript>',
      )
    },
  }
}

export default defineConfig({
  plugins: [react(), nonBlockingAppStylesheet()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
    // Prevent dual-React invalid hook calls when prebundling deps like react-easy-crop
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-easy-crop'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
})
