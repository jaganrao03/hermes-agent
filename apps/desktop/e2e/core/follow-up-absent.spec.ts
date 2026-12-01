/**
 * Smart follow-ups when the `next-prompt` plugin is NOT installed (the e2e sandbox has no plugins, and so
 * does any machine that never installed it): the route 404s by design. The client used to poll it every
 * 400ms for a while after each reply and retry generation on a backoff; it must now ask once, hear 404, and
 * go quiet. Sandbox home + scripted provider, never the live gateway.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { chromium, expect, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { startScriptedProvider } from './provider'

test('a missing follow-up plugin costs one request, not a poll loop', async () => {
  test.setTimeout(180_000)
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('followup-absent')
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()

  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)

  const browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined, args: ['--no-sandbox'] })

  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
    const hits: { path: string; status: number; at: number }[] = []
    const t0 = Date.now()

    page.on('response', r => {
      const u = new URL(r.url())

      if (u.pathname.startsWith('/api/plugins/next-prompt/')) {
        hits.push({ path: u.pathname, status: r.status(), at: Date.now() - t0 })
      }
    })

    await page.goto(webappLaunchLink(sandbox))
    await composer(page).waitFor({ state: 'visible', timeout: 240_000 })

    provider.script('U1-abs', [{ text: ['ABS-REPLY: a plain answer with no plugin installed. '] }])
    await composer(page).click()
    await composer(page).fill('U1-abs hello')
    await page.locator('[data-slot="composer-root"] button[type="submit"]').click({ timeout: 15_000 })
    await expect(page.getByText('ABS-REPLY').first()).toBeVisible({ timeout: 90_000 })

    // The old loop polled every 400ms and retried generation at +2s/+8s/+23s: a 25s window
    // held 60+ requests. Wait out the whole retry ladder, then count.
    await page.waitForTimeout(25_000)

    console.log(`next-prompt requests after one reply: ${hits.length} ${JSON.stringify(hits)}`)
    expect(hits.length, 'the client asked at least once (the feature is wired)').toBeGreaterThan(0)
    expect(hits.length, 'a 404 must end the polling and the generation retries').toBeLessThanOrEqual(2)
    expect(hits.every(h => h.status === 404)).toBe(true)

    // Quiet means quiet: no later request after the first answer.
    const last = hits.at(-1)!.at
    expect(Date.now() - t0 - last, 'nothing was requested in the final 15s').toBeGreaterThan(15_000)
  } finally {
    await browser.close()
    await provider.close()
    sandbox.cleanup()
  }
})
