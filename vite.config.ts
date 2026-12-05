import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  // Server-side only: read without a VITE_ prefix so the key is never bundled into client code
  const env = {...loadEnv(mode, process.cwd(), ''), ...process.env};
  const apiKey = env.API_KEY;

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // Forward API calls to the FastAPI backend (npm run api), attaching the API key.
      // Because the proxy authenticates every request, the dev server binds to loopback only.
      host: '127.0.0.1',
      proxy: {
        '/api': {
          target: env.API_URL || 'http://localhost:8000',
          changeOrigin: true,
          headers: apiKey ? {'X-API-Key': apiKey} : {},
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
