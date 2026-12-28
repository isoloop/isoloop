// The host bench's page (bench/host/README.md): cross-origin isolated, for the
// finest timers a page can have, and built from the packages' source.
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, defineConfig } from 'vite';
import { isoloop } from '../../packages/vite/src/index.ts';

export default defineConfig({
  root: fileURLToPath(new URL('./app', import.meta.url)),
  resolve: { conditions: ['@isoloop/source', ...defaultClientConditions] },
  plugins: [
    isoloop({
      crossOriginIsolated: true,
      isolates: { idle: 'isolates/idle.ts', slow: 'isolates/slow.ts', bus: 'isolates/bus.ts' },
    }),
  ],
  build: { target: 'es2022' },
  base: './',
});
