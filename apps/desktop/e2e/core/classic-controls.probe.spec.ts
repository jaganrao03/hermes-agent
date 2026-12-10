import { expect, test } from '@playwright/test'

import { seedUiPreferences } from '../ui-preferences-seed'

import { composer, send, webappLaunchLink, withWebapp } from './harness'

const PROMPT = 'U51-classiccontrols Copy this exact prompt.'
const REPLY = 'Here is the exact reply to quote.'

for (const mobile of [false, true]) {
  test(`built classic controls on ${mobile ? 'phone viewport' : 'desktop'}`, async () => {
    await withWebapp(mobile ? 'classic-phone' : 'classic-desk', async (sandbox, provider, browser) => {
      provider.script('U51-classiccontrols', [{ text: [REPLY] }])
      seedUiPreferences(sandbox.hermesHome, {
        'hermes.desktop.guidance.v1': JSON.stringify({ checkIn: 'dismissed', firstTimeSplash: 'seen', renameSplash: 'not_applicable', usageStatsOffer: 'cleared' })
      })
      const context = await browser.newContext({
        hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce',
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
        userAgent: mobile ? 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' : undefined,
        permissions: ['clipboard-read', 'clipboard-write']
      })
      try {
        const page = await context.newPage()
        await page.route('**/api/usage/limits*', route => route.fulfill({ json: { providers: [] } }))
        await page.goto(webappLaunchLink(sandbox))
        await expect(composer(page)).toBeVisible({ timeout: 45_000 })
        const expectedEntry = process.env.CLASSIC_CONTROLS_ENTRY
        expect(expectedEntry).toBeTruthy()
        expect(await page.locator('script[type=module][src*="/assets/index-"]').getAttribute('src')).toContain(expectedEntry!)
        const donut = page.getByTestId('usage-donut').filter({ visible: true }).first()
        if (mobile) {
          await donut.tap({ timeout: 7_500 })
        } else {
          await donut.click({ timeout: 7_500 })
        }
        const limits = page.getByRole('region', { name: 'Limits', exact: true })
        await expect(limits.getByText('No provider is reporting limits or a balance.')).toBeVisible({ timeout: 7_500 })
        await page.keyboard.press('Escape')
        await expect(limits).toBeHidden()
        if (mobile) {
          const cdp = await context.newCDPSession(page)
          const drawer = page.locator('[data-narrow-overlay="sessions"]')
          async function swipe(xs: number[]) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: xs[0], y: 340 }] })
            for (const x of xs.slice(1)) {
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 340 }] })
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          }
          await expect(drawer).toBeHidden({ timeout: 7_500 })
          await swipe([48, 75, 105, 150, 202])
          await expect(drawer).toBeVisible({ timeout: 7_500 })
          await swipe([180, 145, 110, 66, 22])
          await expect(drawer).toBeHidden({ timeout: 7_500 })
        }
        if (mobile) {
          await composer(page).fill(PROMPT)
          await page.getByRole('button', { name: 'Send', exact: true }).tap()
        } else {
          await send(page, PROMPT)
        }
        await expect(page.getByText(REPLY, { exact: true })).toBeVisible({ timeout: 30_000 })
        const prompt = page.locator('[data-slot="aui_user-message-root"]').filter({ hasText: PROMPT }).first()
        if (!mobile) {
          await prompt.hover()
        }
        const copy = prompt.getByRole('button', { name: 'Copy', exact: true })
        if (mobile) {
          await copy.tap({ timeout: 7_500 })
        } else {
          await copy.click({ timeout: 7_500 })
        }
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PROMPT)
        const reply = page.locator('[data-slot="aui_response-group"]').filter({ hasText: REPLY }).first()
        if (!mobile) {
          await reply.hover()
        }
        const quote = reply.getByRole('button', { name: 'Reply to message' }).filter({ visible: true }).first()
        if (mobile) {
          await quote.tap({ timeout: 7_500 })
        } else {
          await quote.click({ timeout: 7_500 })
        }
        await expect(composer(page)).toContainText(REPLY, { timeout: 7_500 })
      } finally {
        await context.close()
      }
    })
  })
}
