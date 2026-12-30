import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

import { readFileSync } from 'node:fs'
import { localContracts } from './src/application/sources/localContracts.ts'

export default defineConfig(({ mode }) => ({
  define: {
    __LOCAL_CONTRACTS__: mode === 'operational'
      ? JSON.stringify(localContracts(JSON.parse(readFileSync(new URL('./private/source-aliases.json', import.meta.url), 'utf8'))))
      : 'undefined',
  },
  base: './',
  publicDir: false,

  plugins: [
    react(),
    viteSingleFile(),
  ],

  build: {
    outDir: mode === 'operational' ? 'node_modules/.tmp/operational-dist' : 'dist',
    target: 'es2023',
    modulePreload: false,
  },

  test: {
    environment: 'node',
    include: [
      'src/**/*.test.{ts,tsx}',
      'tests/**/*.test.{ts,tsx}',
    ],
  },
}))
