import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/client1/design1/',
  server: {
    strictPort: true,
  },
});
