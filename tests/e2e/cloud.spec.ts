import { expect, test, type Browser, type Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { newMap, node, openApp, shoot } from './helpers'

/**
 * Cloud sync with the real sync server and a real PostgreSQL. The server is not part of this repository (it is
 * proprietary); its own CI runs these tests against it. To run them here you need a built server that appends its
 * login links to a file (MAIL_FILE) and allows this page's address (PUBLIC_URL=http://localhost:1420):
 *
 *   MINDROOT_SYNC_URL=http://localhost:8788 MINDROOT_SYNC_MAIL=/path/to/mail.jsonl pnpm e2e cloud
 *
 * Without those two variables the tests are skipped (so they are skipped in the CI of this repository).
 */
const SERVER = process.env.MINDROOT_SYNC_URL
const MAIL = process.env.MINDROOT_SYNC_MAIL
test.skip(!SERVER || !MAIL, 'set MINDROOT_SYNC_URL and MINDROOT_SYNC_MAIL to run the cloud sync tests')

const TOUR_OFF = { cookies: [], origins: [{ origin: 'http://localhost:1420', localStorage: [{ name: 'mr.tour', value: 'done' }] }] }

const links = (): { to: string; url: string }[] =>
  existsSync(MAIL!) ? readFileSync(MAIL!, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []

/** The sign-in link that was "sent" to `email` after the first `known` links. */
async function waitForLink(email: string, known: number): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const l = links().slice(known).filter((x) => x.to === email)
    if (l.length) return l[l.length - 1].url
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no sign-in link for ${email}`)
}

/** Open Settings, then the Cloud sync tab. It retries: right after a reload the app has not attached its keys yet. */
async function openCloudPanel(page: Page) {
  await expect(async () => {
    if (!(await page.getByRole('dialog').count())) await page.keyboard.press('Control+,')
    await page.getByRole('button', { name: /^Cloud sync/ }).click({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })
}

/** Only the signed-in panel has the storage meter. (The email address alone is not enough: the "Check your email" card shows it too.) */
const signedInPanel = (page: Page) => page.getByRole('progressbar', { name: 'Storage' })

async function signIn(page: Page, email: string) {
  await openCloudPanel(page)
  await page.getByText('Advanced: use another server').click()
  await page.getByLabel('Server address').fill(SERVER!)
  await page.getByRole('button', { name: 'Save address' }).click()
  await page.getByLabel('Email').fill(email)
  const known = links().length
  await page.getByRole('button', { name: 'Send sign-in link' }).click()
  await expect(page.getByText('Check your email')).toBeVisible()
  await page.getByLabel('Sign-in link').fill(await waitForLink(email, known))
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(signedInPanel(page)).toBeVisible()
  await expect(page.getByText(email, { exact: true })).toBeVisible()
}

async function twoDevices(browser: Browser) {
  const a = await (await browser.newContext({ storageState: TOUR_OFF })).newPage()
  const b = await (await browser.newContext({ storageState: TOUR_OFF })).newPage()
  return { a, b }
}

/** Press Sync now in the settings (the command palette exists only in the editor) and wait until the run is over. */
async function syncNow(page: Page) {
  await openCloudPanel(page)
  const started = page.waitForResponse((r) => r.url().includes('/api/v1/changes'))
  await page.getByRole('button', { name: 'Sync now' }).click()
  await started
  await expect(page.getByText('Syncing…')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

async function addChild(page: Page, parent: string, text: string) {
  await node(page, parent).click()
  await page.keyboard.press('Tab')
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
  await expect(node(page, text)).toBeVisible()
  await page.waitForTimeout(900) // autosave is debounced 600 ms
}

test.describe('cloud sync (two browsers, the real server)', () => {
  test('sign in, a map reaches the second device, edits on both converge', async ({ browser }) => {
    test.setTimeout(90_000)
    const email = `e2e-${Date.now()}@example.com`
    const { a, b } = await twoDevices(browser)

    await newMap(a, '# Shared plan\n- Alpha\n- Beta')
    await signIn(a, email)
    await a.keyboard.press('Escape')
    await syncNow(a)

    await openApp(b)
    await signIn(b, email)
    await b.keyboard.press('Escape')
    await syncNow(b)
    await b.getByText('Shared plan').first().click() // the map came down to the second device
    await expect(node(b, 'Alpha')).toBeVisible()

    // an edit on each device, then three syncs: everything is on both
    await addChild(a, 'Alpha', 'from A')
    await addChild(b, 'Beta', 'from B')
    await syncNow(a)
    await syncNow(b)
    await syncNow(a)
    for (const page of [a, b]) {
      await expect(node(page, 'from A')).toBeVisible()
      await expect(node(page, 'from B')).toBeVisible()
    }
  })

  test('the panel in all its states, on a computer and on a phone', async ({ browser }) => {
    const email = `e2e-shots-${Date.now()}@example.com`
    const { a } = await twoDevices(browser)
    await openApp(a)
    await openCloudPanel(a)
    await expect(a.getByRole('button', { name: 'Send sign-in link' })).toBeVisible()
    await shoot(a, 'cloud-signed-out')

    await a.getByLabel('Email').fill('not-an-address')
    await a.getByRole('button', { name: 'Send sign-in link' }).click()
    await expect(a.getByRole('alert')).toContainText('valid email')
    await shoot(a, 'cloud-error')

    await a.getByText('Advanced: use another server').click()
    await a.getByLabel('Server address').fill(SERVER!)
    await a.getByRole('button', { name: 'Save address' }).click()
    await a.getByLabel('Email').fill(email)
    const known = links().length
    await a.getByRole('button', { name: 'Send sign-in link' }).click()
    await expect(a.getByText('Check your email')).toBeVisible()
    await shoot(a, 'cloud-link-sent')

    await a.getByLabel('Sign-in link').fill('nonsense')
    await expect(a.getByRole('alert')).toContainText('does not look like a sign-in link')
    await expect(a.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled()

    await a.getByLabel('Sign-in link').fill(await waitForLink(email, known))
    await a.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(signedInPanel(a)).toBeVisible()
    await expect(a.getByText(email, { exact: true })).toBeVisible()
    await shoot(a, 'cloud-signed-in')
  })

  test('a passkey: add it on one device, then sign in with it (a virtual authenticator)', async ({ browser }) => {
    const email = `e2e-passkey-${Date.now()}@example.com`
    const context = await browser.newContext({ storageState: TOUR_OFF })
    const page = await context.newPage()
    // Chromium's virtual authenticator: a fingerprint reader that is always satisfied, with discoverable credentials
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })
    await openApp(page)
    await signIn(page, email)

    await page.getByLabel('Name for this passkey').fill('E2E laptop')
    await page.getByRole('button', { name: 'Add a passkey' }).click()
    await expect(page.getByRole('list').getByText('E2E laptop')).toBeVisible()
    await shoot(page, 'cloud-passkeys')

    // sign out, then sign in again with the passkey alone: no email is typed
    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.getByRole('dialog', { name: 'Sign out of cloud sync?' }).getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Send sign-in link' })).toBeVisible()
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    await expect(signedInPanel(page)).toBeVisible()
    await expect(page.getByText(email, { exact: true })).toBeVisible()
    await expect(page.getByRole('list').getByText('E2E laptop')).toBeVisible()

    // remove it: it no longer signs in
    await page.getByRole('button', { name: 'Remove passkey E2E laptop' }).click()
    await page.getByRole('dialog', { name: 'Remove this passkey?' }).getByRole('button', { name: 'Remove' }).click()
    await expect(page.getByText('No passkeys yet')).toBeVisible()
  })

  test('billing: Upgrade opens the payment page, and the app notices when the plan changes', async ({ browser }) => {
    // The payment service is not part of this test (the server tests cover it against a stand-in): the two answers that
    // would come from it are stubbed, and the plan flips a few seconds after the person "pays".
    test.setTimeout(60_000)
    const context = await browser.newContext({ storageState: TOUR_OFF })
    const page = await context.newPage()
    let paidAt = 0
    await page.route('**/api/v1/me', async (route) => {
      const real = await (await route.fetch()).json()
      const paid = paidAt > 0 && Date.now() - paidAt > 6000
      await route.fulfill({ json: { ...real, plan: paid ? 'paid' : 'free', billing: { enabled: true, customer: paid } } })
    })
    await page.route('**/api/v1/billing/checkout', async (route) => {
      paidAt = Date.now()
      await route.fulfill({ json: { url: 'http://localhost:1420/#/mock-checkout' } })
    })
    await openApp(page)
    await signIn(page, `e2e-billing-${Date.now()}@example.com`)
    await expect(page.getByText('Free plan', { exact: true })).toBeVisible()
    await shoot(page, 'cloud-upgrade')

    const opened = context.waitForEvent('page')
    await page.getByRole('button', { name: 'Upgrade' }).click()
    expect((await opened).url()).toContain('#/mock-checkout') // the payment page, in its own tab

    await expect(page.getByText(/Your plan is now paid/)).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('Paid plan', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Manage plan' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Upgrade' })).toHaveCount(0)
    await shoot(page, 'cloud-paid')
  })

  test('on a phone the header chip opens Settings on the Cloud tab, and the tab is in view', async ({ browser }) => {
    // Playwright scrolls a tab into view before it clicks it, so a click on the tab proves nothing: the chip opens
    // Settings straight on the tab, as it does for a person.
    const { a } = await twoDevices(browser)
    await a.setViewportSize({ width: 390, height: 844 })
    await openApp(a)
    await signIn(a, `e2e-phone-${Date.now()}@example.com`)
    await a.keyboard.press('Escape')
    await expect(a.getByRole('dialog')).toHaveCount(0)
    await a.getByTitle(/Synced with the cloud|Syncing with the cloud/).click()
    const dialog = a.getByRole('dialog')
    const nav = a.getByRole('navigation', { name: 'Settings sections' })
    const tab = nav.getByRole('button', { name: /^Cloud sync/ })
    await expect(tab).toHaveAttribute('aria-current', 'page')
    // what the user sees is the dialog: the open tab must lie inside it, so the strip must have scrolled to it
    await expect(async () => {
      const [d, t] = [await dialog.boundingBox(), await tab.boundingBox()]
      expect(t!.x).toBeGreaterThanOrEqual(d!.x - 1)
      expect(t!.x + t!.width).toBeLessThanOrEqual(d!.x + d!.width + 1)
    }).toPass({ timeout: 3000 })
    // the strip scrolls sideways; it does not stretch past the screen
    await expect(async () => {
      const strip = await nav.evaluate((el) => ({ right: el.getBoundingClientRect().right, inner: innerWidth, sw: el.scrollWidth, cw: el.clientWidth }))
      expect(strip.right <= strip.inner + 1 && strip.sw > strip.cw, JSON.stringify(strip)).toBe(true)
    }).toPass({ timeout: 3000 })
    await expect(a.getByRole('progressbar', { name: 'Storage' })).toBeInViewport()
  })

  test('a link that someone else made asks for consent before it signs this browser in', async ({ browser }) => {
    // The attack: a stranger asks for a link for THEIR account and gets you to open it. Used silently, it would
    // sign you in as them and copy your maps to their account. This browser never asked for the link.
    const strangerEmail = `stranger-${Date.now()}@example.com`
    const stranger = await (await browser.newContext({ storageState: TOUR_OFF })).newPage()
    const askForLink = async (email: string) => {
      await openApp(stranger)
      await openCloudPanel(stranger)
      await stranger.getByText('Advanced: use another server').click()
      await stranger.getByLabel('Server address').fill(SERVER!)
      const save = stranger.getByRole('button', { name: 'Save address' })
      if (await save.isEnabled()) await save.click() // already saved on the second visit: the button is off
      await stranger.getByLabel('Email').fill(email)
      const known = links().length
      await stranger.getByRole('button', { name: 'Send sign-in link' }).click()
      return waitForLink(email, known)
    }
    // the victim's browser knows the server, but never asked for a link
    const victimState = { cookies: [], origins: [{ origin: 'http://localhost:1420', localStorage: [{ name: 'mr.tour', value: 'done' }, { name: 'mr.plugin.mindroot.cloud', value: JSON.stringify({ enabled: false, serverUrl: SERVER, intervalMin: 5, onChange: true, onQuit: true }) }] }] }
    const victim = await (await browser.newContext({ storageState: victimState })).newPage()

    await victim.goto(await askForLink(strangerEmail))
    const ask = victim.getByRole('dialog', { name: `Sign in as ${strangerEmail}?` })
    await expect(ask).toBeVisible()
    await expect(ask).toContainText('maps on this device will be copied to that account')
    await shoot(victim, 'cloud-consent')
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(victim.getByRole('dialog')).toHaveCount(0)
    expect(victim.url()).not.toContain('/auth/') // the token is not left in the address
    await openCloudPanel(victim)
    await expect(victim.getByText('Not signed in')).toBeVisible() // nothing happened
    await expect(victim.getByRole('progressbar', { name: 'Storage' })).toHaveCount(0)
    await victim.keyboard.press('Escape')

    // the same, and the person agrees: now it signs in
    await victim.goto(await askForLink(strangerEmail))
    await victim.getByRole('dialog', { name: `Sign in as ${strangerEmail}?` }).getByRole('button', { name: 'Sign in', exact: true }).click()
    await openCloudPanel(victim)
    await expect(signedInPanel(victim)).toBeVisible()
  })

  test('a used link says so, and the session survives a reload', async ({ browser }) => {
    const email = `e2e-reuse-${Date.now()}@example.com`
    const { a } = await twoDevices(browser)
    await openApp(a)
    await openCloudPanel(a)
    await a.getByText('Advanced: use another server').click()
    await a.getByLabel('Server address').fill(SERVER!)
    await a.getByRole('button', { name: 'Save address' }).click()
    await a.getByLabel('Email').fill(email)
    const known = links().length
    await a.getByRole('button', { name: 'Send sign-in link' }).click()
    const link = await waitForLink(email, known)
    await a.getByLabel('Sign-in link').fill(link)
    await a.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(signedInPanel(a)).toBeVisible()

    await a.reload() // still signed in: the session is kept
    await openCloudPanel(a)
    await expect(signedInPanel(a)).toBeVisible()
    await expect(a.getByText(email, { exact: true })).toBeVisible()

    // the same link again, on a device that is not signed in
    const other = await (await browser.newContext({ storageState: TOUR_OFF })).newPage()
    await openApp(other)
    await openCloudPanel(other)
    await other.getByText('Advanced: use another server').click()
    await other.getByLabel('Server address').fill(SERVER!)
    await other.getByRole('button', { name: 'Save address' }).click()
    await other.getByLabel('Email').fill(email)
    await other.getByRole('button', { name: 'Send sign-in link' }).click()
    await other.getByLabel('Sign-in link').fill(link) // the first link: already used
    await other.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(other.getByRole('alert')).toContainText(/expired|already used/)
  })
})
