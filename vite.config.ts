import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';

/** Stamps dist/sw.js with a per-build cache name so old caches are dropped on activate. */
function swVersion(): Plugin {
  let outDir = 'dist';
  return {
    name: 'sw-version',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const file = join(outDir, 'sw.js');
      const src = readFileSync(file, 'utf8');
      writeFileSync(file, src.replaceAll('__BUILD_ID__', String(Date.now())));
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [preact(), swVersion()],
});
