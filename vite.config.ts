import path from 'path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  // GitHub Pages 部署在子路径（/nikolat-client/），由 VITE_BASE 在构建时指定。
  // 本地 dev 和自托管根路径都用默认的 '/'。
  // 改这里的同时记得 wasm-loader 用的是 import.meta.env.BASE_URL —— 那里不能写死 '/wasm/...'。
  base: process.env.VITE_BASE || '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
})
