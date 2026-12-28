import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Only the isolated QA folder retains hashed assets during parallel browser runs.
// Production and release verification always build into a fresh output folder.
const staged = process.env.QH_STAGE === '1'
const previewServer = {
  fs: {
    deny: [
      '.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/data/**', '**/*.sqlite*', '**/.sandbox/**',
      '**/*.db', '**/*.db-*', '**/backups/**',
    ],
  },
  proxy: { '/api': 'http://127.0.0.1:4173' },
}
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: staged ? '.sandbox/stage' : 'dist',
    emptyOutDir: !staged,
    rolldownOptions: { input: { desk: 'index.html', mobile: 'mobile/index.html' } },
  },
  server: previewServer,
})
