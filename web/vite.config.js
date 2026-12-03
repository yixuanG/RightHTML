import { defineConfig } from 'vite'

// `npm run dev` serves the page on 4528 and proxies the API to the bridge on
// 4527. changeOrigin makes the bridge's Host guard see its own origin; the
// session cookie is host-scoped, so it is sent on both ports.
export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: {
    port: 4528,
    fs: { allow: ['..'] },
    proxy: { '/api': { target: 'http://127.0.0.1:4527', changeOrigin: true } },
  },
})
