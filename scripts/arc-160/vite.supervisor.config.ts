import { builtinModules } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.env.ARC160_SUPERVISOR_OUT_DIR
  ? path.resolve(process.env.ARC160_SUPERVISOR_OUT_DIR)
  : path.resolve(__dirname, '.bundle-out');

const nodeExternals = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`)
]);

export default defineConfig({
  root: __dirname,
  build: {
    outDir,
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    lib: {
      entry: path.resolve(__dirname, 'supervisor-entry.ts'),
      formats: ['cjs'],
      fileName: () => 'arc-160-supervisor.cjs'
    },
    rollupOptions: {
      external: (id: string) => nodeExternals.has(id) || id.startsWith('node:'),
      output: {
        inlineDynamicImports: true
      }
    }
  }
});
