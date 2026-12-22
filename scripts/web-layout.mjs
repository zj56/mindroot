#!/usr/bin/env node
// Arranges dist/ for the website, after `vite build --mode web`:
//   dist/site/index.html  ->  dist/index.html      the landing page, at /
//   dist/index.html       ->  dist/app/index.html  the app, at /app/
// The files under /assets/ and the public files keep their place.
// BASE_PATH (for example /mindroot/) moves the pages under that prefix, as GitHub Pages project sites need.
// The desktop app (`pnpm build`) does not use this script; its dist/index.html is the app.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const dist = new URL('../dist/', import.meta.url)
const at = (p) => new URL(p, dist)
const fail = (msg) => { console.error(`web-layout: ${msg}`); process.exit(1) }

const trimmed = (process.env.BASE_PATH ?? '').replace(/^\/+|\/+$/g, '')
const base = trimmed ? `/${trimmed}/` : '/'
const siteUrl = (process.env.SITE_URL || 'https://mindroot.app').replace(/\/+$/, '')

if (!existsSync(at('site/index.html'))) fail('dist/site/index.html is missing. Run `vite build --mode web` first (or `pnpm build:web`).')
if (existsSync(at('app/index.html'))) fail('dist/app/index.html exists already. Build again before you run this script.')

// Vite prefixes the files it emits with the base, but links written in the HTML (`/app/`, `/`) keep their
// root address. Prefix the ones that still start at the root.
const withBase = (html) => base === '/' ? html : html.replace(/\b(href|src)="(\/(?!\/)[^"]*)"/g, (all, attr, url) =>
  url.startsWith(base) ? all : `${attr}="${base}${url.slice(1)}"`)

// The app page: its address is /app/, and search engines must show the landing page, not this empty shell.
let app = readFileSync(at('index.html'), 'utf8')
const swap = (from, to) => {
  if (!app.includes(from)) fail(`the app page has no "${from}". Update scripts/web-layout.mjs.`)
  app = app.replace(from, to)
}
swap('<link rel="canonical" href="https://mindroot.app/" />', `<link rel="canonical" href="${siteUrl}/app/" />\n    <meta name="robots" content="noindex, follow" />`)
swap('<meta property="og:url" content="https://mindroot.app/" />', `<meta property="og:url" content="${siteUrl}/app/" />`)
app = withBase(app)
mkdirSync(at('app/'), { recursive: true })
writeFileSync(at('app/index.html'), app)

let site = readFileSync(at('site/index.html'), 'utf8')
if (/(src|href)="\.\.?\//.test(site)) fail('the landing page has a relative address. It would break at /.')
site = withBase(site)
  .replace('href="https://mindroot.app/"', `href="${siteUrl}/"`)
  .replace('content="https://mindroot.app/"', `content="${siteUrl}/"`)
  .replace('content="https://mindroot.app/og.png"', `content="${siteUrl}/og.png"`)
  .replace('"url": "https://mindroot.app/"', `"url": "${siteUrl}/"`)
  .replace('"image": "https://mindroot.app/og.png"', `"image": "${siteUrl}/og.png"`)
writeFileSync(at('index.html'), site)
rmSync(at('site/'), { recursive: true })

// The service worker (public/sw.js): it keeps the app page, the icons and every hashed file for offline start.
// BUILD changes with the files, so the browser sees a new worker on each deploy and drops the old copies.
if (!existsSync(at('sw.js'))) fail('dist/sw.js is missing. It comes from public/sw.js.')
const listing = (dir, prefix = '') => readdirSync(new URL(dir, dist), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? listing(`${dir}${e.name}/`, `${prefix}${e.name}/`) : [`${prefix}${e.name}`])
const assets = listing('assets/').filter((f) => !f.endsWith('.map')).map((f) => `assets/${f}`)
const files = [...new Set(['app/', 'manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', ...assets])].sort()
for (const f of files) if (f !== 'app/' && !existsSync(at(f))) fail(`the service worker names ${base}${f}, but dist/ has no such file`)
const precache = files.map((f) => `${base}${f}`)
const build = createHash('sha256').update(precache.join('\n')).update(app).digest('hex').slice(0, 12)
let sw = readFileSync(at('sw.js'), 'utf8')
if (!sw.includes('/*__PRECACHE__*/ []') || !sw.includes("'__BUILD__'") || !sw.includes("/*__BASE__*/ '/'")) fail('public/sw.js lost its placeholders. Update scripts/web-layout.mjs.')
sw = sw.replace('/*__PRECACHE__*/ []', JSON.stringify(precache))
  .replace("'__BUILD__'", JSON.stringify(build))
  .replace("/*__BASE__*/ '/'", JSON.stringify(base))
writeFileSync(at('sw.js'), sw)

console.log(`web-layout: ${base} is the landing page, ${base}app/ is the app, sw.js keeps ${precache.length} files (build ${build})`)
