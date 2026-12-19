import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const usePolling = process.env.CHOKIDAR_USEPOLLING === 'true';

export default defineConfig({
  plugins: [react()],
  base: '/',
  server: {
    strictPort: true,
    watch: usePolling ? { usePolling: true, interval: 300 } : undefined,
  },
});
