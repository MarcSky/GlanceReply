import { defineConfig } from 'vite'

export default defineConfig({
  base: '/app/',
  build: { target: 'es2022' },
  server: { proxy: { '^/(me|settings|pair|google|integrations|account|tasks|practice)': 'http://localhost:8787' } },
})
