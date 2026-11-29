/**
 * Queued messages on a phone-width, touch-only browser: the whole-queue Steer and Send now verbs must be
 * finger-sized, reachable with the queue collapsed, and do what they say against a real turn.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { chromium, expect, type Page, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { gate, startScriptedProvider } from './provider'

const FINGER = 44

interface Seen {
  aborted: boolean
  marker: null | string
  users: string[]
}

async function waitForNoVeil(page: Page) {
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('*')).some(el => {
        const style = getComputedStyle(el)
        const r = el.getBoundingClientRect()

        return (
          style.position === 'fixed' &&
          r.left <= 1 &&
          r.top <= 1 &&
          r.right >= innerWidth - 1 &&
          r.bottom >= innerHeight - 1 &&
          Number(style.opacity) > 0.05 &&
          style.pointerEvents !== 'none'
        )
      }),
    undefined,
    { timeout: 60_000 }
  )
}

/** Run one turn that stays open, queue two messages behind it with the Queue button, and hand back the page. */
async function withTwoQueued(
  body: (ctx: { page: Page; release: () => void; completions: () => Seen[] }) => Promise<void>
) {
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('phonequeue')
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)

  const browser = await chromium.launch({
    args: ['--no-sandbox'],
    executablePath: process.env.HERMES_E2E_CHROMIUM || undefined
  })

  const snapshot = (): Seen[] =>
    provider.completions.map(c => ({
      aborted: c.aborted,
      marker: c.marker,
      users: (c.body?.messages ?? [])
        .filter((m: { role: string }) => m.role === 'user')
        .map((m: { content: unknown }) => (typeof m.content === 'string' ? m.content : ''))
    }))

  try {
    const context = await browser.newContext({
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      viewport: { height: 844, width: 390 }
    })

    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(webappLaunchLink(sandbox))
    await expect(composer(page)).toBeVisible({ timeout: 120_000 })
    await waitForNoVeil(page)

    const decline = page.getByRole('button', { name: 'No thanks' })

    if (await decline.isVisible().catch(() => false)) {
      await decline.click()
    }

    const hold = gate()
    provider.script('U1-qa', [{ holdAfterFirstChunk: hold, text: ['U1-qa ', 'running ', 'long ', 'reply'] }])
    provider.script('U2-qb', [{ text: ['U2-qb ', 'queued ', 'reply'] }])
    provider.script('U3-qc', [{ text: ['U3-qc ', 'second ', 'queued'] }])

    const input = composer(page)
    await input.click()
    await input.fill('U1-qa first')
    await page.locator('[data-slot="composer-root"] button[type="submit"]').click()
    await provider.streamStarted('U1-qa')

    for (const text of ['U2-qb queued one', 'U3-qc queued two']) {
      await input.click()
      await input.fill(text)
      await page.locator('[data-slot="composer-root"] button[aria-label="Queue message"]').click()
      await page.waitForTimeout(400)
    }

    await expect(page.getByText(/^2 Queued$/)).toBeVisible()
    await body({ completions: snapshot, page, release: () => hold.open() })
  } finally {
    await browser.close().catch(() => undefined)
    await provider.close()
    sandbox.cleanup()
  }
}

test('queue verbs are finger-sized and reachable with the queue collapsed', async () => {
  test.setTimeout(150_000)

  await withTwoQueued(async ({ page, release }) => {
    // Collapsed: the header verbs are on screen without opening the list.
    const steer = page.locator('[data-slot="queue-steer-all"]')
    const send = page.locator('[data-slot="queue-send-all"]')
    await expect(steer).toBeVisible()
    await expect(send).toBeVisible()
    expect((await steer.boundingBox())?.height).toBeGreaterThanOrEqual(FINGER)
    expect((await send.boundingBox())?.height).toBeGreaterThanOrEqual(FINGER)

    // Expanded: a touch screen has no hover, so the row's own actions must already be visible.
    await page.getByText(/^2 Queued$/).click()
    const actions = page.locator('[data-slot="composer-status-stack"] .status-row-actions').first()
    await expect(actions).toBeVisible()
    expect(await actions.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
    release()
  })
})

test('Send now interrupts the running turn and runs the queue in order', async () => {
  test.setTimeout(150_000)

  await withTwoQueued(async ({ completions, page, release }) => {
    await page.locator('[data-slot="queue-send-all"]').tap()

    await expect(page.getByText('U3-qc second queued')).toBeVisible({ timeout: 30_000 })
    release()
    const seen = completions()
    expect(seen.find(c => c.marker === 'U1-qa')?.aborted).toBe(true)
    expect(seen.map(c => c.marker)).toEqual(['U1-qa', 'U2-qb', 'U3-qc'])
    await expect(page.getByText(/\d+ Queued/)).toHaveCount(0)
  })
})

test('Steer hands the queue to the live turn without stopping it', async () => {
  test.setTimeout(150_000)

  await withTwoQueued(async ({ completions, page, release }) => {
    await page.locator('[data-slot="queue-steer-all"]').tap()

    // Taken off the queue at once, while the first turn is still streaming.
    await expect(page.getByText(/\d+ Queued/)).toHaveCount(0)
    expect(completions().find(c => c.marker === 'U1-qa')?.aborted).toBe(false)
    release()

    // Nothing is lost: the turn finishes untouched, then both messages are answered in order.
    await expect(page.getByText('U1-qa running long reply')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('U3-qc second queued')).toBeVisible({ timeout: 30_000 })
    const seen = completions()
    expect(seen.every(c => !c.aborted)).toBe(true)
    expect(seen.map(c => c.marker)).toEqual(['U1-qa', 'U2-qb', 'U3-qc'])
  })
})
