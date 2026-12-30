import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// Developer-only harness build. Output stays under node_modules/.tmp and is never
// part of the production artifact.
export default defineConfig({
  root: 'poc',
  base: './',
  publicDir: false,
  plugins: [viteSingleFile()],
  build: {
    outDir: '../node_modules/.tmp/poc-dist',
    emptyOutDir: true,
    target: 'es2023',
    modulePreload: false,
  },
})
