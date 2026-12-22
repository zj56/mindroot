#!/usr/bin/env node
// Checks that the web version installs its service worker and starts with no network.
// Run it against a website build (`pnpm build:web && pnpm preview`) or the live site:
//   node scripts/check-pwa.mjs [base-url]        default: http://localhost:4173
// Exit code 0 = every check passed.
import { chromium } from '@playwright/test'

const base = (process.argv[2] ?? 'http://localhost:4173').replace(/\/$/, '')
const basePath = new URL(`${base}/`).pathname
const failures = []
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what) }

const browser = await chromium.launch()
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' })
  const page = await ctx.newPage()
  await page.goto(`${base}/app/`)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  check(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the service worker controls the page')

  const kept = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((k) => k.startsWith('mindroot-'))
    return { names, count: names.length ? (await (await caches.open(names[0])).keys()).length : 0 }
  })
  check(kept.names.length === 1, `one cache (${kept.names.join(', ') || 'none'})`)
  check(kept.count > 20, `${kept.count} files kept`)

  const manifest = await page.evaluate(async (url) => (await fetch(url)).json(), `${basePath}manifest.webmanifest`)
  const startUrl = new URL(manifest.start_url, `${basePath}manifest.webmanifest`).pathname
  check(manifest.display === 'standalone' && startUrl === `${basePath}app/`, `the manifest starts the app at ${basePath}app/ in its own window`)

  await ctx.setOffline(true)
  await page.reload()
  await page.waitForSelector('#root *', { timeout: 10_000 })
  check(await page.evaluate(() => document.querySelectorAll('#root button').length > 0), 'offline: the app page opens and shows its buttons')

  // A map must open and keep a new idea offline: everything the editor needs is in the kept files.
  await page.getByLabel('New map', { exact: true }).click()
  await page.getByText('Central idea').first().waitFor({ timeout: 10_000 })
  check(true, 'offline: a new map opens')
} catch (e) {
  check(false, `exception: ${e.message.split('\n')[0]}`)
} finally {
  await browser.close()
}
process.exit(failures.length ? 1 : 0)
