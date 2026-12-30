import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const api = process.env.API_PROXY ?? 'http://127.0.0.1:7001';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom', 'react-router-dom'], data: ['@tanstack/react-query', 'axios', 'socket.io-client', 'zustand'], motion: ['framer-motion'] },
      },
    },
  },
  // A development server must never face the internet: it can be made to read files from the machine it runs on.
  // Production serves the files in dist/ through nginx.
  server: {
    port: 6002,
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '/api': api,
      '/uploads': api,
      '/socket.io': { target: api, ws: true },
      '/ws': { target: api, ws: true },
    },
  },
});
