/**
 * Performance profile of the Webapp on a laptop and a throttled phone, against the e2e sandbox gateway
 * (own home + scripted provider), never the live one. Writes JSON under $PERF_OUT.
 *
 * Measures: cold + warm load, a long transcript, typing latency in it, streaming frame cost, idle polling.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { type BrowserContext, type CDPSession, chromium, type Page, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { startScriptedProvider } from './provider'

const OUT = process.env.PERF_OUT || '/tmp/perf-profile'
const TURNS = Number(process.env.PERF_TURNS || 40)

interface Profile {
  name: string
  w: number
  h: number
  touch: boolean
  cpu: number
  net?: { down: number; up: number; latency: number }
}

const PROFILES: Profile[] = [
  { name: 'laptop', w: 1366, h: 768, touch: false, cpu: 1 },
  { name: 'laptop-4x', w: 1366, h: 768, touch: false, cpu: 4 },
  // Phone over Tailscale: ~4 Mbit/s, 100 ms RTT, a flagship SoC at roughly 4x slower than this host.
  { name: 'phone-4x', w: 390, h: 844, touch: true, cpu: 4, net: { down: 500_000, up: 150_000, latency: 100 } }
].filter(p => !process.env.PERF_ONLY || process.env.PERF_ONLY.split(',').includes(p.name))

const MD = (n: number) =>
  [
    `### Section ${n}\n\n`,
    `Paragraph ${n} with **bold**, _emphasis_, \`inline code\` and a [link](https://example.com/${n}). `,
    'The quick brown fox jumps over the lazy dog while the build server compiles another chunk of the bundle.\n\n',
    '- first bullet item\n- second bullet item\n- third bullet item with a longer sentence that wraps\n\n',
    '```ts\nexport function example(value: number): number {\n  return value * 2 + 1\n}\n```\n\n',
    '| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\n'
  ]

const INIT = () => {
  const w = window as unknown as Record<string, unknown>
  const long: number[] = []
  const events: number[] = []
  const frames: number[] = []
  w.__perf = { long, events, frames }

  try {
    new PerformanceObserver(l => l.getEntries().forEach(e => long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: true })
  } catch {
    /* unsupported */
  }

  try {
    new PerformanceObserver(l => l.getEntries().forEach(e => events.push(Math.round(e.duration)))).observe({
      type: 'event',
      durationThreshold: 16,
      buffered: true
    } as PerformanceObserverInit)
  } catch {
    /* unsupported */
  }

  let last = performance.now()

  const tick = (t: number) => {
    frames.push(Math.round(t - last))
    last = t
    requestAnimationFrame(tick)
  }

  requestAnimationFrame(tick)
}

const reset = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as { __perf: { long: number[]; events: number[]; frames: number[] } }).__perf
    p.long.length = 0
    p.events.length = 0
    p.frames.length = 0
  })

const read = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as { __perf: { long: number[]; events: number[]; frames: number[] } }).__perf
    const f = p.frames.slice(2)
    const sorted = [...f].sort((a, b) => a - b)

    return {
      longTasks: p.long.length,
      longTaskMs: p.long.reduce((a, b) => a + b, 0),
      longestTaskMs: Math.max(0, ...p.long),
      slowEvents: p.events.length,
      worstEventMs: Math.max(0, ...p.events),
      frames: f.length,
      framesOver50: f.filter(x => x > 50).length,
      framesOver100: f.filter(x => x > 100).length,
      worstFrameMs: Math.max(0, ...f),
      p95FrameMs: sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0
    }
  })

async function metrics(cdp: CDPSession) {
  const { metrics: m } = await cdp.send('Performance.getMetrics')
  const g = Object.fromEntries(m.map((x: { name: string; value: number }) => [x.name, x.value]))

  return {
    heapMB: Math.round((g.JSHeapUsedSize / 1048576) * 10) / 10,
    domNodes: g.Nodes,
    listeners: g.JSEventListeners,
    layouts: g.LayoutCount,
    recalcStyles: g.RecalcStyleCount,
    scriptS: Math.round(g.ScriptDuration * 100) / 100,
    layoutS: Math.round(g.LayoutDuration * 100) / 100,
    styleS: Math.round(g.RecalcStyleDuration * 100) / 100
  }
}

async function throttle(ctx: BrowserContext, page: Page, p: Profile) {
  const cdp = await ctx.newCDPSession(page)

  if (p.cpu > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: p.cpu })
  }

  if (p.net) {
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: p.net.down,
      uploadThroughput: p.net.up,
      latency: p.net.latency
    })
  }

  return cdp
}

test('perf profile', async () => {
  test.setTimeout(3_000_000)
  fs.mkdirSync(OUT, { recursive: true })
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('perf')
  const pluginSrc = path.join(process.env.HOME || '', '.hermes', 'plugins', 'next-prompt')
  const withPlugin = fs.existsSync(path.join(pluginSrc, 'plugin.yaml'))
  writeProviderHome(sandbox.hermesHome, provider.url, withPlugin ? 'plugins:\n  enabled:\n    - next-prompt\n' : '')

  if (withPlugin) {
    fs.cpSync(pluginSrc, path.join(sandbox.hermesHome, 'plugins', 'next-prompt'), {
      recursive: true,
      filter: src => !/__pycache__|[/]tests([/]|$)|\.git([/]|$)/.test(src)
    })
    provider.scriptPrompt('chips', 'Recent conversation', [{ text: [JSON.stringify(['Go deeper on that', 'Show an example', 'Summarize it'])] }], { beatMarker: true })
  }

  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)
  const report: Record<string, unknown> = {}
  const browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined, args: ['--no-sandbox'] })
  const save = () => fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify(report, null, 1))

  try {
    let n = 0

    for (const p of PROFILES) {
      n++
      const rec: Record<string, unknown> = { profile: p }
      report[p.name] = rec

      try {
        const ctx = await browser.newContext({
          viewport: { width: p.w, height: p.h },
          deviceScaleFactor: p.touch ? 2 : 1,
          isMobile: p.touch,
          hasTouch: p.touch,
          userAgent: p.touch
            ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'
            : undefined
        })

        await ctx.addInitScript(INIT)
        const page = await ctx.newPage()
        const bytes = { total: 0, files: 0, js: 0, css: 0, other: 0 }
        const reqs: Record<string, number> = {}
        let counting = true

        const cdp0 = await throttle(ctx, page, p)
        const perfCdp = await ctx.newCDPSession(page)
        await perfCdp.send('Performance.enable')
        await cdp0.send('Network.enable')
        const sizes = new Map<string, string>()

        cdp0.on('Network.responseReceived', (e: { requestId: string; response: { url: string; mimeType: string } }) =>
          sizes.set(e.requestId, e.response.mimeType)
        )

        cdp0.on('Network.loadingFinished', (e: { requestId: string; encodedDataLength: number }) => {
          if (!counting) {
            return
          }

          const mt = sizes.get(e.requestId) || ''
          bytes.total += e.encodedDataLength
          bytes.files++

          if (/javascript/.test(mt)) {
            bytes.js += e.encodedDataLength
          } else if (/css/.test(mt)) {
            bytes.css += e.encodedDataLength
          } else {
            bytes.other += e.encodedDataLength
          }
        })

        page.on('request', r => {
          const u = new URL(r.url())
          const k = `${r.method()} ${u.pathname.replace(/[0-9a-f]{8,}/g, ':id').slice(0, 70)}`
          reqs[k] = (reqs[k] ?? 0) + 1
        })

        // 1 — cold load (empty HTTP cache).
        const link = webappLaunchLink(sandbox)
        const t0 = Date.now()
        await page.goto(link, { waitUntil: 'commit' })
        await composer(page).waitFor({ state: 'visible', timeout: 300_000 })
        rec.coldComposerMs = Date.now() - t0

        rec.coldPaint = await page.evaluate(() => {
          const pe = Object.fromEntries(performance.getEntriesByType('paint').map(e => [e.name, Math.round(e.startTime)]))
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined

          return { ...pe, domInteractive: Math.round(nav?.domInteractive ?? 0), load: Math.round(nav?.loadEventEnd ?? 0) }
        })

        await page.waitForTimeout(2500)
        rec.coldBytes = { ...bytes, totalKB: Math.round(bytes.total / 1024), jsKB: Math.round(bytes.js / 1024), cssKB: Math.round(bytes.css / 1024) }
        rec.coldLong = await read(page)
        rec.coldMetrics = await metrics(perfCdp)
        rec.coldRequests = { ...reqs }

        // 2 — warm reload (HTTP cache warm, same context).
        counting = false
        const t1 = Date.now()
        await page.reload({ waitUntil: 'commit' })
        await composer(page).waitFor({ state: 'visible', timeout: 300_000 })
        rec.warmComposerMs = Date.now() - t1
        await page.waitForTimeout(1500)
        rec.warmLong = await read(page)

        // 3 — build a long transcript.
        const tB = Date.now()

        for (let i = 0; i < TURNS; i++) {
          const m = `U${i + 1}-${n}pf`
          provider.script(m, [{ text: [...MD(i), ...MD(i + 1)] }])
          const box = composer(page)
          await box.click()
          await box.fill(`${m} please respond ${i}`)
          await page.locator('[data-slot="composer-root"] button[type="submit"]').click({ timeout: 30_000 })
          await page.getByText(`please respond ${i}`).first().waitFor({ state: 'visible', timeout: 120_000 })
          await page.locator('[data-slot="composer-root"] button[aria-label*="Stop" i]').waitFor({ state: 'detached', timeout: 120_000 }).catch(() => undefined)
        }

        rec.buildTranscriptMs = Date.now() - tB
        await page.waitForTimeout(1000)
        rec.longTranscript = await metrics(perfCdp)

        // 4 — typing latency inside the long transcript.
        await reset(page)
        const box = composer(page)
        await box.click()
        const m0 = await metrics(perfCdp)
        await perfCdp.send('Profiler.enable')
        await perfCdp.send('Profiler.setSamplingInterval', { interval: 200 })
        await perfCdp.send('Profiler.start')
        const tT = Date.now()
        await page.keyboard.type('profiling the typing latency inside a long transcript now', { delay: 30 })
        rec.typingMs = Date.now() - tT
        const { profile } = await perfCdp.send('Profiler.stop')
        const m1 = await metrics(perfCdp)
        rec.typing = await read(page)

        rec.typingDelta = {
          layouts: m1.layouts - m0.layouts,
          recalcStyles: m1.recalcStyles - m0.recalcStyles,
          scriptS: Math.round((m1.scriptS - m0.scriptS) * 1000) / 1000,
          layoutS: Math.round((m1.layoutS - m0.layoutS) * 1000) / 1000,
          styleS: Math.round((m1.styleS - m0.styleS) * 1000) / 1000
        }

        // Self time per function from the sampling profile.
        const self = new Map<string, number>()
        const byId = new Map<number, { callFrame: { functionName: string; url: string; lineNumber: number } }>()
        profile.nodes.forEach((nd: any) => byId.set(nd.id, nd))

        profile.samples.forEach((id: number, i: number) => {
          const cf = byId.get(id)!.callFrame
          const k = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber}`
          self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0))
        })

        rec.typingTop = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${Math.round(v / 1000)}ms ${k}`)
        await box.fill('')

        // 5 — streaming a long reply.
        await reset(page)
        const sm = `U${TURNS + 1}-${n}pf`
        provider.script(sm, [{ text: Array.from({ length: 12 }, (_, i) => MD(i + 100)).flat() }])
        await box.fill(`${sm} stream a long reply`)
        const ms0 = await metrics(perfCdp)
        await perfCdp.send('Profiler.setSamplingInterval', { interval: 250 })
        await perfCdp.send('Profiler.start')
        await page.locator('[data-slot="composer-root"] button[type="submit"]').click({ timeout: 30_000 })
        const tS = Date.now()
        // A DOM text waiter would pollute the profile with Playwright's own tree walk.
        await page.waitForTimeout(Number(process.env.PERF_STREAM_WAIT || 4000))
        rec.streamMs = Date.now() - tS
        const { profile: sp } = await perfCdp.send('Profiler.stop')
        const ms1 = await metrics(perfCdp)
        rec.streaming = await read(page)

        rec.streamDelta = {
          layouts: ms1.layouts - ms0.layouts,
          recalcStyles: ms1.recalcStyles - ms0.recalcStyles,
          scriptS: Math.round((ms1.scriptS - ms0.scriptS) * 1000) / 1000,
          layoutS: Math.round((ms1.layoutS - ms0.layoutS) * 1000) / 1000,
          styleS: Math.round((ms1.styleS - ms0.styleS) * 1000) / 1000
        }

        const sself = new Map<string, number>()
        const sbyId = new Map<number, any>()
        sp.nodes.forEach((nd: any) => sbyId.set(nd.id, nd))

        sp.samples.forEach((id: number, i: number) => {
          const cf = sbyId.get(id).callFrame
          const k = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber}:${cf.columnNumber}`
          sself.set(k, (sself.get(k) ?? 0) + (sp.timeDeltas[i] ?? 0))
        })

        rec.streamTop = [...sself.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, v]) => `${Math.round(v / 1000)}ms ${k}`)
        rec.afterStreamMetrics = await metrics(perfCdp)

        // 6 — scrolling the long transcript.
        await reset(page)

        await page.evaluate(async () => {
          const el = Array.from(document.querySelectorAll('*')).find(e => {
            const s = getComputedStyle(e)

            return /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 500 && e.clientHeight > 200
          })

          if (!el) {
            return
          }

          for (let i = 0; i < 40; i++) {
            el.scrollTop = Math.max(0, el.scrollHeight * (1 - i / 40))
            await new Promise(r => requestAnimationFrame(() => r(null)))
          }
        })

        rec.scrolling = await read(page)

        // 7 — idle for 20 s: what does the app poll?
        for (const k of Object.keys(reqs)) {
          delete reqs[k]
        }

        await reset(page)
        await page.waitForTimeout(20_000)
        rec.idle20s = { requests: Object.fromEntries(Object.entries(reqs).sort((a, b) => b[1] - a[1]).slice(0, 12)), main: await read(page) }

        await ctx.close()
      } catch (e) {
        rec.error = String(e).slice(0, 500)
      }

      save()
    }
  } finally {
    await browser.close()
    await provider.close()
    sandbox.cleanup()
  }
})
