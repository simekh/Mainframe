import { readFileSync } from 'node:fs';
import { defineConfig } from 'electron-vite';
import solid from 'vite-plugin-solid';

/** The status line script claudeStatusLine.ts reads beside the bundle, as it reads it beside its source in tests. */
const statusLineScript = {
  name: 'status-line-script',
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void }) {
    this.emitFile({ type: 'asset', fileName: 'statusLine.cjs', source: readFileSync('src/main/agents/statusLine.cjs', 'utf8') });
  },
};

export default defineConfig({
  main: { plugins: [statusLineScript] },
  // The preload runs sandboxed, so it may require nothing but `electron`: bundle every dependency.
  preload: { build: { externalizeDeps: false } },
  renderer: { plugins: [solid()] },
});
