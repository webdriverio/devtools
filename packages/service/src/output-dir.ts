import { resolveAdapterOutputDir } from '@wdio/devtools-core'

export interface OutputDirConfig {
  outputDir?: string
  rootDir?: string
}

export function resolveServiceOutputDir(config: OutputDirConfig): string {
  return resolveAdapterOutputDir({
    userConfiguredDir: config.outputDir || config.rootDir
  })
}
