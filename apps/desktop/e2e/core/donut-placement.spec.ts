/**
 * Usage-donut popup placement, measured in a real mobile + laptop browser against the e2e sandbox gateway
 * (own home + scripted provider), never the live one.
 *
 * The contract: the panel opens DIRECTLY above the ring (small gap, never overlapping it), fully inside the
 * visible viewport, whatever the device, scroll, tall composer or on-screen keyboard.
 * Output: JSON at $DONUT_OUT.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { chromium, expect, type Page, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { startScriptedProvider } from './provider'

const OUT = process.env.DONUT_OUT || '/tmp/donut-placement'

interface Geometry {
  gap: number // ring top -> panel bottom; positive = panel is above the ring
  overlaps: boolean
  panel: { top: number; bottom: number; left: number; right: number }
  ring: { top: number; bottom: number; left: number; right: number }
  visible: { top: number; bottom: number; left: number; right: number }
  inside: boolean
}

const measure = async (page: Page): Promise<Geometry | null> =>
  page.evaluate(() => {
    const ring = document.querySelector('[data-testid="usage-donut-group"]')?.getBoundingClientRect()
    const panel = document.querySelector('[data-testid="usage-popover"]')?.getBoundingClientRect()
    const vv = window.visualViewport

    if (!ring || !panel) {
      return null
    }

    const r = (b: DOMRect) => ({ top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) })

    const visible = {
      top: Math.round(vv?.offsetTop ?? 0),
      bottom: Math.round((vv?.offsetTop ?? 0) + (vv?.height ?? window.innerHeight)),
      left: Math.round(vv?.offsetLeft ?? 0),
      right: Math.round((vv?.offsetLeft ?? 0) + (vv?.width ?? window.innerWidth))
    }

    return {
      gap: Math.round(ring.top - panel.bottom),
      overlaps: panel.bottom > ring.top && panel.top < ring.bottom && panel.right > ring.left && panel.left < ring.right,
      panel: r(panel),
      ring: r(ring),
      visible,
      inside: panel.top >= visible.top - 1 && panel.bottom <= visible.bottom + 1 && panel.left >= visible.left - 1 && panel.right <= visible.right + 1
    }
  })


/** Every ring must be on-screen and receive the tap; a ring covered by a neighbour cannot be opened. */
const reachable = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="usage-donut-group"] button')].map(b => {
      const r = b.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      const row = document.querySelector('[data-testid="usage-donut-group"]')?.parentElement?.getBoundingClientRect()

      return {
        label: (b.getAttribute('aria-label') || '').slice(0, 40),
        left: Math.round(r.left),
        right: Math.round(r.right),
        shown: r.width > 0 && r.height > 0,
        onScreen: r.left >= 0 && r.right <= window.innerWidth,
        tappable: !!hit && (hit === b || b.contains(hit)),
        coveredBy: hit && hit !== b && !b.contains(hit) ? (hit.getAttribute('data-testid') || hit.getAttribute('aria-label') || hit.tagName).slice(0, 40) : null,
        rowRight: row ? Math.round(row.right) : null,
        vw: window.innerWidth
      }
    })
  )

const open = async (page: Page) => {
  await page.locator('[data-testid="usage-donut-group"] button').first().click({ timeout: 10_000 })
  await expect(page.locator('[data-testid="usage-popover"]')).toBeVisible()
  await page.waitForTimeout(150) // ResizeObserver + one placement pass
}

const close = async (page: Page) => {
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-testid="usage-popover"]')).toHaveCount(0)
}


// What the live gateway returns: several providers, each with windows and balances, so the panel is as tall as
// it is in real use (the bare sandbox reports nothing, which renders a 79px stub and hides placement bugs).
const win = (label: string, left: number) => ({ label, used_percent: 100 - left, remaining_percent: left, resets_at: new Date(Date.now() + 3 * 3_600_000).toISOString(), detail: null, scope: 'account' })

const provider = (id: string, name: string, windows: ReturnType<typeof win>[], details: string[] = []) => ({
  provider: id, name, title: null, plan: 'Pro', source: 'api', fetched_at: new Date().toISOString(), windows, details, unavailable_reason: null, state: 'ready'
})

const USAGE = {
  providers: [
    provider('anthropic', 'Anthropic', [win('Current session', 74), win('Current week', 17), win('Current week (Sonnet)', 41)]),
    provider('openai-codex', 'OpenAI Codex', [win('5 hour', 88), win('Weekly', 52)]),
    provider('nous', 'Nous Portal', [win('Monthly', 63)], ['Balance: $12.50 \u2022 $12.50 topped up']),
    provider('deepseek', 'DeepSeek', [], ['Balance: $4.18']),
    provider('openrouter', 'OpenRouter', [win('Credits', 35)], ['Balance: $7.02']),
    provider('gemini', 'Gemini', [win('Daily', 91), win('Monthly', 80)])
  ]
}

const SCENARIOS = [
  { name: 'laptop', w: 1366, h: 768, mobile: false },
  { name: 'phone', w: 390, h: 844, mobile: true },
  { name: 'phone-small', w: 360, h: 640, mobile: true }
].filter(s => !process.env.DONUT_ONLY || process.env.DONUT_ONLY.split(',').includes(s.name))

test('usage donut popup opens directly above the ring', async () => {
  test.setTimeout(Number(process.env.DONUT_TIMEOUT_MS || 420_000))
  fs.mkdirSync(OUT, { recursive: true })
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('donut')
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)
  const report: Record<string, Record<string, Geometry | null>> = {}
  const ringFailures: string[] = []

  const browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined, args: ['--no-sandbox'] })

  try {
    for (const s of SCENARIOS) {
      // Launch links are single-use: mint one per browser context.
      const link = webappLaunchLink(sandbox)

      const ctx = await browser.newContext({
        viewport: { width: s.w, height: s.h },
        deviceScaleFactor: s.mobile ? 2 : 1,
        isMobile: s.mobile,
        hasTouch: s.mobile
      })

      const page = await ctx.newPage()
      await page.route(/\/api\/usage\/limits/, route => route.fulfill({ json: USAGE }))
      await page.goto(link)
      await expect(composer(page)).toBeVisible({ timeout: 240_000 })
      await expect(page.locator('[data-testid="usage-donut-group"]')).toBeVisible({ timeout: 60_000 })
      const rows: Record<string, Geometry | null> = {}

      // 0. Every ring that is shown is on-screen and tappable (poll: the composer settles after first paint).
      let rings = await reachable(page)

      for (let i = 0; i < 20 && rings.some(r => r.shown && !r.tappable); i++) {
        await page.waitForTimeout(250)
        rings = await reachable(page)
      }

      fs.writeFileSync(path.join(OUT, `${s.name}-rings.json`), JSON.stringify(rings, null, 1))
      const shown = rings.filter(r => r.shown)

      if (shown.length === 0) {ringFailures.push(`${s.name}: no ring is shown`)}

      for (const r of shown) {
        if (!r.onScreen || !r.tappable) {ringFailures.push(`${s.name}: ring "${r.label}" ${r.onScreen ? '' : 'is off-screen '}${r.tappable ? '' : `is covered by ${r.coveredBy}`} (x ${r.left}-${r.right} of ${r.vw})`)}
      }

      // 1. Fresh page.
      await open(page)
      rows.fresh = await measure(page)
      await page.screenshot({ path: path.join(OUT, `${s.name}-fresh.png`) })
      await close(page)

      // 2. A tall multi-line draft: the composer grows upward and moves the ring.
      await composer(page).fill(Array.from({ length: 7 }, (_, i) => `draft line ${i + 1}`).join('\n'))
      await open(page)
      rows.tallDraft = await measure(page)
      await page.screenshot({ path: path.join(OUT, `${s.name}-tall.png`) })
      await close(page)
      await composer(page).fill('')

      // 3. Keyboard open: the visual viewport shrinks but the layout viewport does not (Android Chrome).
      if (s.mobile) {
        const cdp = await ctx.newCDPSession(page)
        const kb = Math.round(s.h * 0.42)

        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: s.w,
          height: s.h - kb,
          deviceScaleFactor: 2,
          mobile: true
        })

        await page.waitForTimeout(250)
        await open(page)
        rows.keyboardOpen = await measure(page)
        await page.screenshot({ path: path.join(OUT, `${s.name}-keyboard.png`) })
        await close(page)

        await cdp.send('Emulation.clearDeviceMetricsOverride')
        await page.waitForTimeout(250)
      }

      // 4. Open, then the viewport changes under the open panel (rotation / URL bar): it must follow the ring.
      await open(page)
      await page.setViewportSize({ width: s.w, height: Math.round(s.h * 0.8) })
      await page.waitForTimeout(250)
      rows.resizedWhileOpen = await measure(page)
      await page.setViewportSize({ width: s.w, height: s.h })
      await close(page)

      report[s.name] = rows
      await ctx.close()
    }
  } finally {
    await browser.close()
    fs.writeFileSync(path.join(OUT, 'donut.json'), JSON.stringify(report, null, 2))
    await provider.close()
  }

  const failures: string[] = [...ringFailures]

  for (const [device, rows] of Object.entries(report)) {
    for (const [state, g] of Object.entries(rows)) {
      if (!g) {
        failures.push(`${device}/${state}: popup or ring missing`)

        continue
      }

      if (g.overlaps) {failures.push(`${device}/${state}: panel overlaps the ring`)}

      if (!g.inside) {failures.push(`${device}/${state}: panel outside the visible viewport ${JSON.stringify(g.panel)} vs ${JSON.stringify(g.visible)}`)}

      if (g.gap < 0 || g.gap > 24) {failures.push(`${device}/${state}: gap above ring is ${g.gap}px (want 0-24)`)}
    }
  }

  expect(failures, JSON.stringify(report, null, 1)).toEqual([])
})
