/**
 * Status-bar (footer) legibility probe. Sandbox home + scripted provider, never the live gateway.
 * For each viewport: every status-bar item's label, the width it is given vs the width it needs,
 * and whether the bar itself can be panned. Writes $FOOTER_OUT/footer.json + screenshots.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { chromium, expect, type Page, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { startScriptedProvider } from './provider'

const OUT = process.env.FOOTER_OUT || '/tmp/footer-probe'

const VIEWPORTS = [
  { name: 'phone-360', w: 360, h: 780, touch: true },
  { name: 'phone-390', w: 390, h: 844, touch: true },
  { name: 'phone-land', w: 844, h: 390, touch: true },
  { name: 'laptop-1366', w: 1366, h: 768, touch: false }
].filter(v => !process.env.FOOTER_ONLY || process.env.FOOTER_ONLY.split(',').includes(v.name))

/** The full-screen "connecting" veil swallows touches until the backend answers. */
async function waitForNoVeil(page: Page) {
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('*')).some(el => {
        const style = getComputedStyle(el)
        const r = el.getBoundingClientRect()

        return style.position === 'fixed' && r.left <= 1 && r.top <= 1 && r.right >= innerWidth - 1 && r.bottom >= innerHeight - 1 && Number(style.opacity) > 0.05 && style.pointerEvents !== 'none'
      }),
    undefined,
    { timeout: 120_000 }
  )
}

const PROBE = () => {
  const bar = document.querySelector<HTMLElement>('[data-slot="statusbar"]')

  if (!bar) {return null}

  const barBox = bar.getBoundingClientRect()
  const cs = getComputedStyle(bar)
  const labelled: Array<Record<string, unknown>> = []

  // Leaf-most elements that carry visible text.
  for (const el of Array.from(bar.querySelectorAll<HTMLElement>('*'))) {
    const own = Array.from(el.childNodes).some(n => n.nodeType === 3 && (n.textContent || '').trim())

    if (!own) {continue}

    const r = el.getBoundingClientRect()

    if (r.width === 0 || r.height === 0) {continue}

    labelled.push({
      text: (el.textContent || '').trim().slice(0, 40),
      given: Math.round(el.clientWidth),
      needs: Math.round(el.scrollWidth),
      truncated: el.scrollWidth > el.clientWidth + 1,
      left: Math.round(r.left),
      right: Math.round(r.right),
      offscreen: r.right > innerWidth + 1 || r.left < -1
    })
  }

  return {
    barWidth: Math.round(barBox.width),
    barScrollWidth: bar.scrollWidth,
    pannable: bar.scrollWidth > bar.clientWidth + 1 && /(auto|scroll)/.test(cs.overflowX),
    overflowX: cs.overflowX,
    docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    items: Array.from(bar.querySelectorAll<HTMLElement>(':scope > div > *')).map(it => {
      const st = getComputedStyle(it)

      return { tag: it.tagName.toLowerCase(), text: (it.textContent || '').trim().slice(0, 30), w: Math.round(it.getBoundingClientRect().width), pad: `${st.paddingLeft}/${st.paddingRight}`, gap: st.columnGap, cls: it.className.toString().slice(0, 140), kids: it.children.length }
    }),
    labelled
  }
}

test('status bar stays legible', async () => {
  test.setTimeout(600_000)
  fs.mkdirSync(OUT, { recursive: true })
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('footer')
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)
  const browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined, args: ['--no-sandbox'] })
  const report: Record<string, unknown> = {}

  try {
    for (const v of VIEWPORTS) {
      const ctx = await browser.newContext({
        viewport: { width: v.w, height: v.h },
        deviceScaleFactor: 2,
        hasTouch: v.touch,
        isMobile: v.touch && v.w < 800
      })

      const page = await ctx.newPage()
      await page.goto(webappLaunchLink(sandbox))
      await composer(page).waitFor({ state: 'visible', timeout: 240_000 })
      await waitForNoVeil(page)
      await page.waitForTimeout(1500)
      const measured = (await page.evaluate(PROBE)) as Record<string, unknown> | null

      report[v.name] = measured

      // A real touch swipe along the bar: it must pan, and must not open the sidebar drawer.
      if (v.touch && v.w < 800 && measured) {
        const box = await page.evaluate(() => {
          const r = document.querySelector('[data-slot="statusbar"]')!.getBoundingClientRect()

          return { y: Math.round(r.top + r.height / 2) }
        })

        const hit = await page.evaluate(([x, y]) => {
          const el = document.elementFromPoint(x, y) as HTMLElement | null
          const bar = document.querySelector<HTMLElement>('[data-slot="statusbar"]')!
          const cs = getComputedStyle(bar)

          return { at: el ? `${el.tagName}.${(el.className || '').toString().slice(0, 40)}|${(el.textContent || '').slice(0, 20)}` : null, y, touchAction: cs.touchAction, barTop: Math.round(bar.getBoundingClientRect().top), barH: Math.round(bar.getBoundingClientRect().height), vh: innerHeight, vvh: Math.round(window.visualViewport?.height || 0) }
        }, [Math.round(v.w * 0.8), box.y])

        measured.hit = hit
        const cdp = await ctx.newCDPSession(page)
        const pt = (x: number) => [{ x, y: box.y, id: 1 }]
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(Math.round(v.w * 0.8)) })

        for (let i = 1; i <= 10; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(Math.round(v.w * 0.8) - i * 20) })
          await page.waitForTimeout(16)
        }

        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await page.waitForTimeout(500)

        measured.afterSwipe = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>('[data-slot="statusbar"]')!
          const last = Array.from(bar.querySelectorAll<HTMLElement>('button')).pop()!
          const r = last.getBoundingClientRect()

          return {
            scrollLeft: Math.round(bar.scrollLeft),
            lastLabel: (last.textContent || '').trim(),
            lastFullyVisible: r.left >= 0 && r.right <= innerWidth + 1,
            drawerOpen: !!document.querySelector('[data-state="open"][role="dialog"], [data-mobile-sidebar-open="true"]')
          }
        })

        await page.screenshot({ path: path.join(OUT, `${v.name}-panned.png`) })
      }

      await page.screenshot({ path: path.join(OUT, `${v.name}.png`) })
      await ctx.close()
    }
  } finally {
    fs.writeFileSync(path.join(OUT, 'footer.json'), JSON.stringify(report, null, 1))
    await browser.close()
  }

  expect(Object.keys(report).length).toBe(VIEWPORTS.length)
})
