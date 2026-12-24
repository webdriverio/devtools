import { expect, it } from 'vitest'
import { TestedSites } from '../src/private-sites.js'

const PUBLIC = 'http://93.184.215.14/a.css'
const PRIVATE = [
  'http://127.0.0.1:9200/',
  'http://localhost:9200/',
  'http://[::1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://169.254.169.254/latest/meta-data',
  'http://10.1.2.3/',
  'http://192.168.0.1/'
]

const reached = async (sites: TestedSites, urls: string[]) => {
  const may = await Promise.all(urls.map((url) => sites.mayReach(url)))
  return urls.filter((_, index) => may[index])
}

it('keeps a run on a public site away from this machine and its network', async () => {
  const sites = new TestedSites()
  sites.note([{ url: 'https://93.184.215.14/' }, {}, { url: 'about:blank' }])
  expect(await reached(sites, [PUBLIC, ...PRIVATE])).toEqual([PUBLIC])
})

it('reads them for a run on a site that is private itself, until the next run', async () => {
  const sites = new TestedSites()
  sites.note([{ url: 'http://localhost:3000/login' }])
  expect(await reached(sites, PRIVATE)).toEqual(PRIVATE)
  sites.clear()
  expect(await reached(sites, PRIVATE)).toEqual([])
})
