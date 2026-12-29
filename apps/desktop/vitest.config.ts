import { defineConfig } from 'vitest/config'
import openPacksPlugin from './openPacksPlugin'

export default defineConfig({
  plugins: [openPacksPlugin({ packMode: 'demo' })],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
