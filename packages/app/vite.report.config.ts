import { mergeConfig } from 'vite'

import { singleFile } from './single-file.js'
import base from './vite.config.js'

/** The player as one HTML page, which `show-trace --html` writes traces into. */
export default mergeConfig(base, {
  publicDir: false,
  plugins: [singleFile()],
  build: {
    outDir: 'dist/report',
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rolldownOptions: { output: { codeSplitting: false } }
  }
})
