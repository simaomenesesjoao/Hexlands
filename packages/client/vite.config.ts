import { defineConfig } from 'vite';

// `npm run dev -w @hexlands/client` serves the client with hot reload and proxies the game server.
export default defineConfig({
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: {
    host: '0.0.0.0',
    proxy: {
      '/ws': { target: 'ws://localhost:3000', ws: true },
      '/api': 'http://localhost:3000',
    },
  },
});
