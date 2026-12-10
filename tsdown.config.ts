import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/middleware/feature-flag/index.ts',
    'src/middleware/cors/index.ts',
    'src/middleware/timing/index.ts',
  ],
  format: ['esm', 'cjs'],
  dts: true,
  // One output file per source module, so each entry only re-exports. A
  // bundler that skips unused re-exports (the package is `sideEffects: false`)
  // then leaves `core/env` out of any graph that does not import `getEnv`,
  // which keeps its computed `process.env` read away from Next.js durable
  // `"use cache"` entries. See `src/core/env.ts`.
  unbundle: true,
})
