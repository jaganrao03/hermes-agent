/**
 * Layout audit of the Webapp across phone / tablet / laptop viewports, against the e2e sandbox gateway
 * (own home + scripted provider), never the live one. Writes JSON + screenshots under $AUDIT_OUT.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { gate, startScriptedProvider } from './provider'

const OUT = process.env.AUDIT_OUT || '/tmp/layout-audit'

const VIEWPORTS = [
  { name: 'phone-360', w: 360, h: 740, touch: true },
  { name: 'phone-390', w: 390, h: 844, touch: true },
  { name: 'phone-land', w: 844, h: 390, touch: true },
  { name: 'tablet-768', w: 768, h: 1024, touch: true },
  { name: 'laptop-1024', w: 1024, h: 700, touch: false },
  { name: 'laptop-1366', w: 1366, h: 768, touch: false },
  { name: 'wide-1920', w: 1920, h: 1080, touch: false }
].filter(v => !process.env.AUDIT_ONLY || process.env.AUDIT_ONLY.split(',').includes(v.name))

const LONG = 'x'.repeat(140)

const STRESS = [
  '## A deliberately long heading that must wrap on a phone without pushing the layout sideways at all\n\n',
  `Unbroken URL: https://example.com/${'a'.repeat(120)}/${'b'.repeat(60)}?q=1234567890\n\n`,
  'Inline: `very_long_inline_code_identifier_that_never_breaks_' + 'z'.repeat(80) + '`\n\n',
  '| Col A | Col B | Col C | Col D | Col E | Col F | Col G |\n|---|---|---|---|---|---|---|\n',
  '| alpha value | bravo value | charlie value | delta value | echo value | foxtrot value | golf value |\n\n',
  '```python\n# ' + 'long code line '.repeat(14) + '\nprint("hello")\n```\n\n',
  '- first item\n- second item with a [link](https://example.com)\n\n> quoted line\n\nEND-OF-STRESS'
]

const AUDIT = () => {
  const vw = innerWidth
  const vh = innerHeight

  const sig = (el: Element) => {
    const h = el as HTMLElement
    const cls = (typeof h.className === 'string' ? h.className : '').split(/\s+/).filter(Boolean).slice(0, 3).join('.')
    const lbl = h.getAttribute('aria-label') || h.getAttribute('title') || (h.textContent || '').trim().slice(0, 24) || `${h.getAttribute('data-slot') || h.tagName.toLowerCase()}|${h.innerHTML.replace(/\s+/g, ' ').slice(0, 90)}`

    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}[${lbl}]`
  }

  const visible = (el: Element) => {
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()

    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0 && r.width > 0 && r.height > 0
  }

  const clipped = (el: Element) => {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p)

      if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.getBoundingClientRect().right <= vw + 1 && p.getBoundingClientRect().left >= -1) {
        return true
      }
    }

    return false
  }

  const inert = (el: Element) => !!el.closest('[inert],[aria-hidden="true"],[data-narrow-overlay],[data-state="closed"],[hidden]')
  const root = document.documentElement
  const offscreen = new Map<string, number>()
  const small = new Map<string, { n: number; w: number; h: number }>()

  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (!visible(el)) {continue}
    const r = el.getBoundingClientRect()

    if ((r.right > vw + 1 || r.left < -1) && !clipped(el) && !inert(el)) {
      const k = sig(el)
      offscreen.set(k, Math.max(offscreen.get(k) ?? 0, Math.round(Math.max(r.right - vw, -r.left))))
    }
  }

  for (const el of Array.from(document.querySelectorAll('button,a[href],[role=button],[role=tab],[role=menuitem],[role=switch],input:not([type=hidden]),select,textarea,summary'))) {
    if (!visible(el) || inert(el)) {continue}
    const r = el.getBoundingClientRect()

    if (r.right < 0 || r.left > vw || r.bottom < 0 || r.top > vh) {continue}

    if (r.width < 44 || r.height < 44) {
      const k = (el.closest('p,li,td,th') ? 'inline:' : '') + sig(el)
      const cur = small.get(k)
      small.set(k, { n: (cur?.n ?? 0) + 1, w: Math.round(r.width), h: Math.round(r.height) })
    }
  }

  const box = document.querySelector('[data-slot="composer-root"] [contenteditable="true"]') as HTMLElement | null
  const cr = box?.getBoundingClientRect()
  const hit = cr ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null
  const inputs = Array.from(document.querySelectorAll('input:not([type=hidden]),textarea,[contenteditable="true"]')).filter(visible)

  return {
    vw,
    vh,
    docScrollW: root.scrollWidth,
    docScrollH: root.scrollHeight,
    bodyScrollW: document.body.scrollWidth,
    hOverflow: root.scrollWidth > vw + 1 || document.body.scrollWidth > vw + 1,
    pageScrollsVertically: root.scrollHeight > vh + 1,
    offscreen: [...offscreen].map(([k, px]) => ({ el: k, px })).sort((a, b) => b.px - a.px).slice(0, 12),
    smallTargets: [...small].map(([k, v]) => ({ el: k, ...v })).sort((a, b) => b.n - a.n).slice(0, 25),
    composer: cr ? { top: Math.round(cr.top), bottom: Math.round(cr.bottom), left: Math.round(cr.left), right: Math.round(cr.right), height: Math.round(cr.height), inViewport: cr.bottom <= vh + 1 && cr.top >= 0, covered: !(hit && (hit === box || box!.contains(hit) || hit.contains(box!))), coveredBy: hit ? sig(hit) : null } : null,
    inputFontPx: inputs.map(i => ({ el: sig(i), px: parseFloat(getComputedStyle(i).fontSize) })).filter(i => i.px < 16).slice(0, 6),
    viewportMeta: document.querySelector('meta[name=viewport]')?.getAttribute('content') ?? null,
    visualViewport: visualViewport ? { w: Math.round(visualViewport.width), h: Math.round(visualViewport.height), scale: visualViewport.scale } : null
  }
}

async function waitForNoVeil(page: Page) {
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('*')).some(el => {
        const style = getComputedStyle(el)
        const r = el.getBoundingClientRect()

        return style.position === 'fixed' && r.left <= 1 && r.top <= 1 && r.right >= innerWidth - 1 && r.bottom >= innerHeight - 1 && Number(style.opacity) > 0.05 && style.pointerEvents !== 'none'
      }),
    undefined,
    { timeout: 90_000 }
  )
}

/** Can each stress element be READ on this viewport: wrapped, scrollable inside its own box, or silently clipped. */
const DETAIL = () => {
  const vw = innerWidth

  const vis = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);

 return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }

  const first = (els: Element[], needle?: string) => els.filter(vis).find(e => !needle || (e.textContent || '').includes(needle))

  const reach = (el: Element | undefined) => {
    if (!el) {return { found: false }}
    const r = el.getBoundingClientRect()
    let box: { how: string; clientW: number; scrollW: number; ox: string } | null = null

    for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
      const st = getComputedStyle(p)
      const he = p as HTMLElement

      if (/(auto|scroll)/.test(st.overflowX)) { box = { how: 'scroll-container', clientW: he.clientWidth, scrollW: he.scrollWidth, ox: st.overflowX };

 break }

      if (/(hidden|clip)/.test(st.overflowX) && he.scrollWidth > he.clientWidth + 1) { box = { how: 'CLIPPED', clientW: he.clientWidth, scrollW: he.scrollWidth, ox: st.overflowX };

 break }
    }

    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20

    return { found: true, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), fitsViewport: r.right <= vw + 1 && r.left >= -1, wrapsLines: Math.round(r.height / lh), nearestBox: box, textFontPx: parseFloat(getComputedStyle(el).fontSize) }
  }

  const silent: string[] = []

  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const he = el as HTMLElement
    const st = getComputedStyle(he)

    if (!vis(he) || he.closest('.sr-only,[inert],[aria-hidden="true"]')) {continue}

    if (/(hidden|clip)/.test(st.overflowX) && st.textOverflow !== 'ellipsis' && he.scrollWidth > he.clientWidth + 2 && he.clientWidth > 0 && (he.textContent || '').trim()) {
      const lbl = he.getAttribute('aria-label') || he.getAttribute('data-slot') || (typeof he.className === 'string' ? he.className.split(/\s+/).slice(0, 3).join('.') : '')
      silent.push(`${he.tagName.toLowerCase()}[${lbl}] client=${he.clientWidth} scroll=${he.scrollWidth} "${(he.textContent || '').trim().slice(0, 30)}"`)
    }
  }


  const preEl = first(Array.from(document.querySelectorAll('pre')))
  const preChain: string[] = []

  for (let p: Element | null = preEl ?? null; p && p !== document.documentElement; p = p.parentElement) {
    const st = getComputedStyle(p)
    const he = p as HTMLElement
    const cls = (typeof he.className === 'string' ? he.className : '').split(/\s+/).filter(Boolean).slice(0, 3).join('.')
    preChain.push(`${he.tagName.toLowerCase()}${cls ? '.' + cls : ''}${he.getAttribute('data-slot') ? '[' + he.getAttribute('data-slot') + ']' : ''} w=${Math.round(he.getBoundingClientRect().width)} client=${he.clientWidth} scroll=${he.scrollWidth} ox=${st.overflowX} disp=${st.display} minw=${st.minWidth} maxw=${st.maxWidth}`)
  }


  const clipEls = Array.from(document.body.querySelectorAll('div,span')).filter(el => {
    const he = el as HTMLElement
    const st = getComputedStyle(he)

    return vis(he) && /(hidden|clip)/.test(st.overflowX) && st.textOverflow !== 'ellipsis' && he.scrollWidth > he.clientWidth + 2 && (he.textContent || '').includes('client v')
  })

  const sb = clipEls[clipEls.length - 1] as HTMLElement | undefined

  const statusbar = sb
    ? {
        containerRight: Math.round(sb.getBoundingClientRect().right),
        client: sb.clientWidth,
        scroll: sb.scrollWidth,
        items: Array.from(sb.querySelectorAll(':scope > *, :scope > * > *')).slice(0, 14).map(c => {
          const r = c.getBoundingClientRect()

          return `${(c.textContent || '').trim().slice(0, 28)} [${Math.round(r.left)}..${Math.round(r.right)}]${r.right > sb.getBoundingClientRect().right + 1 ? ' HIDDEN-PART' : ''}`
        })
      }
    : null

  const tab = Array.from(document.querySelectorAll('span.truncate')).filter(vis).find(e => (e.textContent || '').includes('stress reply')) as HTMLElement | undefined
  const tabTitle = tab ? { textOverflow: getComputedStyle(tab).textOverflow, overflowX: getComputedStyle(tab).overflowX, client: tab.clientWidth, scroll: tab.scrollWidth, parentTextOverflow: getComputedStyle(tab.parentElement!).textOverflow } : null

  const ths = Array.from(document.querySelectorAll('th')).filter(vis)

  return {
    heading: reach(first(Array.from(document.querySelectorAll('h1,h2,h3,h4')), 'deliberately long heading')),
    url: reach(first(Array.from(document.querySelectorAll('a')), 'example.com/aaaa')),
    inlineCode: reach(first(Array.from(document.querySelectorAll('code')).filter(c => !c.closest('pre')), 'very_long_inline_code')),
    table: reach(first(Array.from(document.querySelectorAll('table')))),
    tableCols: { headers: ths.length, lastHeaderRight: ths.length ? Math.round(ths[ths.length - 1].getBoundingClientRect().right) : null },
    pre: reach(first(Array.from(document.querySelectorAll('pre')))),
    quote: reach(first(Array.from(document.querySelectorAll('blockquote')))),
    statusbar,
    tabTitle,
    silentClip: silent.slice(0, 12)
  }
}

/** Touch keyboards treat Enter as a newline, so submit with the button on every viewport. */
async function submit(page: Page, text: string) {
  const box = composer(page)
  await box.click()
  await box.fill(text)
  await page.locator('[data-slot="composer-root"] button[type="submit"]').click({ timeout: 15_000 })
  await expect.poll(async () => ((await box.textContent().catch(() => '')) ?? '').includes(text.slice(0, 12)), { timeout: 60_000 }).toBe(false)
}

const navButtons = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('button,a[href],[role=button]'))
      .map(el => {
        const r = el.getBoundingClientRect()

        return { n: el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 30), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
      })
      .filter(b => b.w > 0 && b.h > 0 && b.n)
      .slice(0, 40)
  )

async function swipeRight(ctx: BrowserContext, page: Page, y: number) {
  const cdp = await ctx.newCDPSession(page)
  const pt = (x: number) => [{ x, y, id: 1 }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(4) })

  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(4 + i * 30) })
    await page.waitForTimeout(16)
  }

  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

test('layout audit across viewports', async () => {
  test.setTimeout(1_800_000)
  fs.mkdirSync(OUT, { recursive: true })
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('audit')
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)
  const report: Record<string, unknown> = {}
  const browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined, args: ['--no-sandbox'] })

  try {
    let n = 0

    for (const v of VIEWPORTS) {
      n++
      const tag = `p${n}`
      const rec: Record<string, unknown> = { viewport: [v.w, v.h], touch: v.touch }
      report[v.name] = rec
      const errors: string[] = []

      try {
        const ctx = await browser.newContext({
          viewport: { width: v.w, height: v.h },
          deviceScaleFactor: v.touch ? 2 : 1,
          isMobile: v.touch && v.w < 800,
          hasTouch: v.touch,
          userAgent: v.touch && v.w < 800 ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36' : undefined
        })

        const page = await ctx.newPage()
        page.on('pageerror', e => errors.push('pageerror: ' + String(e).slice(0, 200)))
        page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text().slice(0, 200)))
        page.on('response', r => r.status() >= 400 && errors.push(`http ${r.status()} ${new URL(r.url()).pathname.slice(0, 80)}`))
        await page.goto(webappLaunchLink(sandbox))
        await composer(page).waitFor({ state: 'visible', timeout: 240_000 })
        await waitForNoVeil(page)
        await page.waitForTimeout(1500)

        const shot = async (state: string) => {
          await page.screenshot({ path: path.join(OUT, `${v.name}-${state}.png`) })
          rec[state] = await page.evaluate(AUDIT)
        }

        rec.buttons = await navButtons(page)
        await shot('1-empty')

        // 2 — stress transcript (long heading, unbroken URL, wide table, code, inline code, quote).
        const m1 = `U1-${tag}`
        provider.script(m1, [{ text: STRESS }])
        await submit(page, `${m1} render the stress reply ${LONG}`)
        await page.getByText('END-OF-STRESS').first().waitFor({ state: 'visible', timeout: 120_000 })
        await page.waitForTimeout(800)
        await shot('2-transcript')
        rec.detail = await page.evaluate(DETAIL)

        // 3 — sidebar / drawer.
        const toggle = page.locator('button[aria-label*="idebar" i], button[aria-label*="avigation" i], button[aria-label*="enu" i], button[aria-label*="ession" i]').filter({ visible: true }).first()

        if (await toggle.count()) {
          await toggle.click({ timeout: 5000 }).catch(e => errors.push('toggle click: ' + String(e).slice(0, 120)))
          rec.drawerVia = 'button'
        } else if (v.touch && v.w < 800) {
          await swipeRight(ctx, page, Math.round(v.h / 2))
          rec.drawerVia = 'swipe'
        }

        await page.waitForTimeout(900)
        await shot('3-sidebar')
        rec.sidebarButtons = await navButtons(page)

        // 4 — settings.
        const settings = page.locator('button,a[href],[role=button],[role=menuitem]').filter({ hasText: /^\s*settings\s*$/i }).filter({ visible: true }).first()
        const settingsAria = page.locator('[aria-label*="ettings" i]').filter({ visible: true }).first()
        const target = (await settings.count()) ? settings : settingsAria

        if (await target.count()) {
          await target.click({ timeout: 5000 }).catch(e => errors.push('settings click: ' + String(e).slice(0, 120)))
          await page.waitForTimeout(1500)
          await shot('4-settings')
          rec.settingsUrl = page.url().replace(/#.*/, '#…')
        } else {
          rec['4-settings'] = 'NOT REACHABLE: no control labelled Settings'
        }

        // 5 — queued follow-ups behind a running turn.
        await page.goto(webappLaunchLink(sandbox))
        await composer(page).waitFor({ state: 'visible', timeout: 120_000 })
        await waitForNoVeil(page)
        const hold = gate()
        const m2 = `U2-${tag}`
        provider.script(m2, [{ holdAfterFirstChunk: hold, text: [`${m2} `, 'running ', 'long ', 'reply'] }])
        provider.script(`U3-${tag}`, [{ text: [`U3-${tag} done`] }])
        provider.script(`U4-${tag}`, [{ text: [`U4-${tag} done`] }])
        await submit(page, `${m2} start a long turn`)
        await provider.streamStarted(m2)

        for (const text of [`U3-${tag} queued follow up number one with enough text to wrap onto a second line on a phone`, `U4-${tag} queued follow up number two`]) {
          await composer(page).click()
          await composer(page).fill(text)
          await page.locator('[data-slot="composer-root"] button[aria-label="Queue message"]').click({ timeout: 10_000 })
          await page.waitForTimeout(400)
        }

        await page.waitForTimeout(800)
        await shot('5-queue')
        hold.open()
        await page.waitForTimeout(1500)
        await ctx.close()
      } catch (e) {
        rec.error = String(e).slice(0, 400)
      }

      rec.errors = [...new Set(errors)].slice(0, 15)
      fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1))
    }
  } finally {
    await browser.close()
    await provider.close()
    sandbox.cleanup()
  }
})
