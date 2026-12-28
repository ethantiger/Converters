import { cpSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { handleApi } from './server/api.mjs';

// pdf.js loads these by URL at runtime, so they must be plain static files.
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
}

const linkHelper: Plugin = {
  name: 'link-helper',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      handleApi(req, res).then((handled) => { if (!handled) next(); }, next);
    });
  },
};

export default defineConfig({
  base: './',
  plugins: [linkHelper],
  server: { host: '127.0.0.1', port: Number(process.env.PORT) || 5183 },
  worker: { format: 'es' },
  // These locate their workers and wasm relative to their own files.
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@imagemagick/magick-wasm', 'pandoc-wasm', '@myriaddreamin/typst-ts-web-compiler'],
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000, assetsInlineLimit: 0 },
});
