import { defineConfig } from 'tsdown';

// One JS build with a shared chunk, so both entries see the same classes
// (`BusError`). Declarations are built per entry instead: each `.d.ts` stands
// alone, so a shared declaration chunk doesn't show up as public API.
export default defineConfig([
  { entry: ['src/index.ts', 'src/watches.ts'], platform: 'neutral', dts: false },
  ...['src/index.ts', 'src/watches.ts'].map((entry) => ({
    entry: [entry],
    platform: 'neutral' as const,
    dts: true,
    dtsOnly: true,
    clean: false,
  })),
]);
