import { defineConfig } from 'tsup'

import { INLINE_PRIVATE_TYPES } from '../../tsup.dts.js'

export default defineConfig({
  entry: ['src/index.ts', 'src/trace-summary-bin.ts'],
  format: ['esm'],
  // This package reads files and fetches over node: modules, so its declarations build against Node's types.
  dts: {
    ...INLINE_PRIVATE_TYPES,
    entry: 'src/index.ts',
    compilerOptions: {
      ...INLINE_PRIVATE_TYPES.compilerOptions,
      types: ['node']
    }
  },
  clean: true
})
