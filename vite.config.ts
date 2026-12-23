import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages serves a project site under /<repository>/.
// Every asset URL and the service worker scope depend on this value.
export const BASE_PATH = '/interpreter/';

export default defineConfig({
  base: BASE_PATH,
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
