import { createHash } from 'node:crypto'
import type { Plugin } from 'vite'

import { reportCsp } from '../shared/src/player-csp.js'
import { TRACE_REPORT_SLOT } from '../shared/src/trace-report.js'

// Vite fills in its list of files to preload after this plugin's hook; one file has none.
// Inside a <script>, only `</script` and `<!--` can end or change the element.
const inlineScript = (code: string): string =>
  code
    .replace(/__VITE_PRELOAD__/g, 'void 0')
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--')

function inlined(page: string, code: string, styles: string): string {
  const hash = `sha256-${createHash('sha256').update(code).digest('base64')}`
  return page
    .replace(/<script[^>]*src=[^>]*><\/script>/, '')
    .replace(/<link[^>]*rel="(?:stylesheet|modulepreload)"[^>]*>/g, '')
    .replace(
      '<head>',
      () =>
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${reportCsp(hash)}" />`
    )
    .replace('</head>', () => `  <style>${styles}</style>\n  </head>`)
    .replace(
      '</body>',
      () =>
        `  ${TRACE_REPORT_SLOT}\n    <script type="module">${code}</script>\n  </body>`
    )
}

/** The one JS and one CSS file of a build, put inside its page, so the page opens from disk with nothing beside it. */
export function singleFile(): Plugin {
  return {
    name: 'devtools-single-file',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle)
      const page = files.find(({ fileName }) => fileName === 'index.html')
      const [script, ...otherScripts] = files.filter(
        (file) => file.type === 'chunk'
      )
      if (page?.type !== 'asset' || !script || otherScripts.length) {
        throw new Error('A report is built from one page and one script')
      }
      const assets = files.filter((file) => file.type === 'asset')
      const styles = assets
        .filter(({ fileName }) => fileName.endsWith('.css'))
        .map(({ source }) => String(source).replace(/<\/style/gi, '<\\/style'))
      let html = String(page.source)
      for (const { fileName, source } of assets) {
        if (fileName.endsWith('.svg')) {
          const image = Buffer.from(source).toString('base64')
          html = html
            .split(`/${fileName}`)
            .join(`data:image/svg+xml;base64,${image}`)
        }
      }
      page.source = inlined(html, inlineScript(script.code), styles.join('\n'))
      for (const { fileName } of files) {
        if (fileName !== page.fileName) {
          delete bundle[fileName]
        }
      }
    }
  }
}
