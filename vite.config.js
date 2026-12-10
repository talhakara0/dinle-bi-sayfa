import { cp } from 'node:fs/promises';
import { defineConfig } from 'vite';

const pdfAssets = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

export default defineConfig({
  plugins: [{
    name: 'pdf-assets',
    async closeBundle() {
      await Promise.all(pdfAssets.map((folder) => cp(
        new URL(`./node_modules/pdfjs-dist/${folder}/`, import.meta.url),
        new URL(`./dist/pdf-assets/${folder}/`, import.meta.url),
        { recursive: true },
      )));
    },
  }],
});
