import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  // Read VITE_* from the repo-root .env (ignored by git); Vite exposes only VITE_* to the page, so backend secrets there stay out.
  envDir: '../..',
  build: { target: 'es2022' },
})
