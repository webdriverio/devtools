// The racy site the race examples drive: one page and two JSON endpoints that
// each answer after a random delay, so the order the page sees them in
// changes from run to run. Modelled on the racy page of AutomatedTester's
// order-based replay prototype. Run it alone with `node examples/race-site/server.mjs`.
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const DEFAULT_RACE_PORT = 4570
/** Upper bounds of each endpoint's random answer delay. /user can answer after the Continue button is enabled (150 ms), so a click can beat it. */
const MAX_DELAY_MS = { user: 300, settings: 300 }

const page = (name) =>
  readFile(fileURLToPath(new URL(`./public/${name}`, import.meta.url)))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const noStore = { 'cache-control': 'no-store' }

const routes = {
  '/': ['text/html', () => page('index.html')],
  '/app.js': ['text/javascript', () => page('app.js')],
  '/user': [
    'application/json',
    async () => {
      await sleep(Math.random() * MAX_DELAY_MS.user)
      return JSON.stringify({ name: 'Ada' })
    }
  ],
  '/settings': [
    'application/json',
    async () => {
      await sleep(Math.random() * MAX_DELAY_MS.settings)
      return JSON.stringify({ greeting: 'Hello' })
    }
  ]
}

export async function startRaceSite(
  port = Number(process.env.RACE_PORT) || DEFAULT_RACE_PORT
) {
  const server = http.createServer(async (req, res) => {
    const route = routes[new URL(req.url ?? '/', 'http://localhost').pathname]
    if (!route) {
      res.writeHead(404, noStore).end('not found')
      return
    }
    const [type, body] = route
    const content = await body()
    res.writeHead(200, { 'content-type': type, ...noStore }).end(content)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(resolve)
      })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startRaceSite().then((site) => console.log(`racy site on ${site.url}`))
}
