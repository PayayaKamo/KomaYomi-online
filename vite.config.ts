import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Hash the final bytes, including Vite's sourceMappingURL comments. No maps or project files. */
function offlineShell(): Plugin {
  return {
    name: 'komayomi-online-shell',
    apply: 'build',
    enforce: 'post',
    writeBundle({ dir }, bundle) {
      if (!dir) this.error('Offline shell requires a build directory');
      const worker = readFileSync(new URL('./scripts/sw.js', import.meta.url), 'utf8');
      const files = [
        'index.html', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
        ...Object.keys(bundle).filter((name) => /^assets\/.+\.(js|css)$/.test(name)).sort(),
      ];
      const integrity = Object.fromEntries(files.map((file) => [
        file, 'sha256-' + createHash('sha256').update(readFileSync(join(dir, file))).digest('base64'),
      ]));
      const revision = createHash('sha256').update(worker).update(JSON.stringify(integrity)).digest('hex').slice(0, 20);
      writeFileSync(join(dir, 'sw.js'), `self.KOMA_SHELL = ${JSON.stringify({ revision, integrity })};\n${worker}`);
    },
  };
}

/**
 * Static build for GitHub Pages. The repository is published under
 * https://<user>.github.io/KomaYomi-online/, so every asset URL needs that prefix.
 */
export default defineConfig({
  base: '/KomaYomi-online/',
  plugins: [react(), offlineShell()],
  build: {
    // Source maps make the deployed bundle easier to debug from the browser.
    sourcemap: true,
    // Keep React cacheable across releases that only change the reader.
    rollupOptions: {
      output: { manualChunks: { react: ['react', 'react-dom'] } },
    },
  },
});
