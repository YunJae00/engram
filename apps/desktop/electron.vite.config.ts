import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { resolve } from 'node:path'

export default defineConfig({
  main: {
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts'), 'embedding-worker': resolve('src/main/embedding-worker.ts'), 'process-worker': resolve('src/main/process-worker.ts'), 'claude-history-worker': resolve('src/main/claude-history-worker.ts'), 'vault-git-worker': resolve('src/main/vault-git-worker.ts') } } },
    plugins: [externalizeDepsPlugin({ exclude: ['core', 'pptxgenjs', 'docx'] })],
  },
  preload: {
    build: { rollupOptions: { input: { index: resolve(import.meta.dirname, 'src/preload/index.ts'), 'friend-link': resolve(import.meta.dirname, 'src/preload/friend-link.ts') } } },
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    build: { rollupOptions: { input: { index: resolve(import.meta.dirname, 'src/renderer/index.html'), 'friend-link': resolve(import.meta.dirname, 'src/renderer/friend-link.html') } } },
    plugins: [react()],
  },
})
