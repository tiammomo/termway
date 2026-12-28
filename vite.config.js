import { compressedAssets } from './scripts/web-assets.mjs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss(), compressedAssets()],
  build: {
    target: 'es2022',
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/@xterm/')) return 'terminal'
          if (/\/node_modules\/(?:react|react-dom|scheduler|mobx|mobx-react-lite)\//.test(id)) return 'runtime'
        },
      },
    },
  },
  logLevel: 'warn',
})
