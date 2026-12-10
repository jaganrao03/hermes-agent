/**
 * 390px mobile Webapp continuity: an active streaming turn survives BOTH
 *  1) backgrounding / OS tab suspension (visibility hidden + dropped WebSocket) and foreground wake, and
 *  2) closing the mobile tab mid-reply and reopening the same chat URL in a brand-new tab behind cookie auth.
 *
 * Also exercises network reconnect and foldable resizing. HERMES_E2E_WEBAPP_UPDATE_DIST
 * opts in to publishing a second build during the journey.
 *
 * Uses the real built Webapp renderer (`pnpm run build:webapp`), a real cookie-gated profile gateway behind
 * a local TCP proxy, and real Chromium at 390x844 touch geometry. Only the model is scripted.
 */

import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

import { type Browser, chromium, expect, type Page, test } from '@playwright/test'

import {
  composer,
  coreAppEnv,
  type CoreSandbox,
  createCoreSandbox,
  currentSessionId,
  DESKTOP_ROOT,
  freePort,
  hermesCli,
  recordWebSockets,
  renderedTranscript,
  REPO_ROOT,
  sandboxProcesses,
  send,
  startTcpProxy,
  writeProviderHome
} from './harness'
import { gate, startScriptedProvider } from './provider'

const nonce = Math.random()
  .toString(36)
  .slice(2, 8)
  .replace(/[^a-z0-9]/g, 'x')
  .padEnd(4, 'q')

const U = (n: number) => `U${n}-mobresume${nonce}`
const A = (n: number) => `A${n}-mobresume${nonce}`

const PYTHON = process.env.HERMES_E2E_PYTHON || 'python3'

function signInGateYaml(port: number, publicUrl: string, user: string, passwordHash: string, secret: string): string {
  return (
    `\nwebapp:\n  enabled: true\n  port: ${port}\n  public_url: ${publicUrl}\n` +
    `dashboard:\n  basic_auth:\n    username: ${user}\n    password_hash: '${passwordHash}'\n    secret: '${secret}'\n`
  )
}

function python(sandbox: CoreSandbox, code: string, ...args: string[]): string {
  const result = spawnSync(PYTHON, ['-c', code, ...args], {
    cwd: REPO_ROOT,
    env: coreAppEnv(sandbox),
    encoding: 'utf8'
  })

  expect(result.status, result.stderr).toBe(0)

  return result.stdout.trim()
}

function threadViewport(page: Page) {
  return page.locator('[data-slot="aui_thread-viewport"]').filter({ visible: true }).first()
}

async function setPageVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate(nextState => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => nextState })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => nextState === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))

    if (nextState === 'visible') {
      window.dispatchEvent(new Event('focus'))
    } else {
      window.dispatchEvent(new Event('blur'))
    }
  }, state)
}

async function markerBubbleCount(page: Page, marker: string): Promise<number> {
  const { bubbles } = await renderedTranscript(page)

  return bubbles.filter(bubble => bubble.text.includes(marker)).length
}

test('390px mobile Webapp resumes an active turn across background suspension and tab close-and-reopen', async () => {
  test.skip(process.platform !== 'linux', 'runs with the other Webapp journeys (Linux CI)')
  test.setTimeout(300_000)
  expect(
    fs.existsSync(
      path.join(process.env.HERMES_E2E_WEBAPP_DIST || path.join(DESKTOP_ROOT, 'dist-webapp'), 'index.html')
    ),
    'the Webapp renderer is built (pnpm run build:webapp)'
  ).toBe(true)

  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('webapp-mobile-resume')
  const updateDist = process.env.HERMES_E2E_WEBAPP_UPDATE_DIST
  const servedDist = updateDist ? path.join(sandbox.root, 'served-renderer') : undefined
  if (servedDist) {
    fs.cpSync(process.env.HERMES_E2E_WEBAPP_DIST || path.join(DESKTOP_ROOT, 'dist-webapp'), servedDist, { recursive: true })
  }
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()
  const proxy = await startTcpProxy(port)
  const origin = `http://127.0.0.1:${proxy.port}`
  const password = python(sandbox, 'import secrets; print("throwaway-" + secrets.token_urlsafe(12))')
  const hash = python(
    sandbox,
    'import sys; from plugins.dashboard_auth.basic import hash_password; print(hash_password(sys.argv[1]))',
    password
  )
  const secret = python(sandbox, 'import secrets; print(secrets.token_hex(32))')
  fs.appendFileSync(
    path.join(sandbox.hermesHome, 'config.yaml'),
    signInGateYaml(port, `http://hermes-webapp.test:${proxy.port}`, 'owner', hash, secret)
  )

  const holdBg = gate()
  const holdReopen = gate()
  const holdOffline = gate()
  let browser: Browser | null = null

  try {
    const started = hermesCli(sandbox, ['webapp', '--no-open', '--skip-build'],
      servedDist ? { HERMES_WEBAPP_DIST: servedDist } : undefined)
    expect(started.code, started.output).toBe(0)

    browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined })
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 390, height: 844 }
    })

    const page = await context.newPage()
    const ws = recordWebSockets(page)

    const login = await page.request.post(`${origin}/auth/password-login`, {
      data: { password, provider: 'basic', username: 'owner' },
      headers: { Origin: origin }
    })
    expect(login.status()).toBe(200)

    for (const assetPath of ['/', '/index.html', '/notification-worker.js']) {
      const response = await page.request.get(`${origin}${assetPath}`)
      expect(response.status(), assetPath).toBe(200)
      expect(response.headers()['cache-control'] ?? '', `${assetPath} Cache-Control`).toContain('no-store')
    }

    await page.goto(`${origin}/`)
    await expect(composer(page)).toBeVisible({ timeout: 180_000 })
    await expect
      .poll(() => ws.sockets.some(socket => socket.url.startsWith(`ws://127.0.0.1:${proxy.port}/api/ws`)))
      .toBe(true)

    // Phase 1: Start an active turn, background the 390px tab + drop its socket, let the turn finish
    // while suspended, then return to foreground and verify the complete reply recovers cleanly.
    provider.script(U(1), [{ holdAfterFirstChunk: holdBg, text: [`${A(1)} `, 'resumed ', 'after ', 'background'] }])
    await send(page, `${U(1)} survive background switch`, 'Enter', ws)
    await provider.streamStarted(U(1))
    await expect(threadViewport(page)).toContainText(A(1), { timeout: 60_000 })
    await expect.poll(() => currentSessionId(page)).not.toBe('')
    const sessionId = await currentSessionId(page)

    // Keep the tab offline while backgrounded so it genuinely misses the tail frames and must recover.
    let suspended = true
    await page.route(`${origin}/api/webapp/socket-ticket*`, async route => {
      if (suspended) {
        await route.fulfill({
          body: JSON.stringify({ detail: 'tab suspended in background' }),
          contentType: 'application/json',
          status: 503
        })

        return
      }

      await route.continue()
    })

    const socketsBeforeBg = ws.sockets.length
    await setPageVisibility(page, 'hidden')
    const lifecycle = await context.newCDPSession(page)
    await lifecycle.send('Page.setWebLifecycleState', { state: 'frozen' })
    expect(proxy.dropAll()).toBeGreaterThanOrEqual(1)

    holdBg.open()
    await expect
      .poll(() => provider.completions.some(c => c.marker === U(1) && c.finished), { timeout: 60_000 })
      .toBe(true)

    suspended = false
    await page.unroute(`${origin}/api/webapp/socket-ticket*`)
    await lifecycle.send('Page.setWebLifecycleState', { state: 'active' })
    // Chromium can resume a frozen page without emitting focus/visibilitychange.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('resume'))
    })

    await expect.poll(() => ws.sockets.length, { timeout: 30_000 }).toBeGreaterThan(socketsBeforeBg)
    await expect(threadViewport(page)).toContainText('resumed after background', { timeout: 60_000 })
    expect(await markerBubbleCount(page, U(1))).toBe(1)
    expect(await markerBubbleCount(page, A(1))).toBe(1)

    // Phase 2: Start a second streaming turn, close the tab mid-reply, and reopen the same chat URL
    // in a brand-new 390px tab using the existing sign-in cookie.
    provider.script(U(2), [{ holdAfterFirstChunk: holdReopen, text: [`${A(2)} `, 'finished ', 'after ', 'reopen'] }])
    await send(page, `${U(2)} survive tab close and reopen`, 'Enter', ws)
    await provider.streamStarted(U(2))
    await expect(threadViewport(page)).toContainText(A(2), { timeout: 60_000 })

    const chatUrl = `${origin}/#/${encodeURIComponent(sessionId)}`
    await page.close()

    const reopened = await context.newPage()
    const reopenedWs = recordWebSockets(reopened)
    await reopened.goto(chatUrl)
    await expect(composer(reopened)).toBeVisible({ timeout: 120_000 })
    await expect.poll(() => currentSessionId(reopened)).toBe(sessionId)
    await expect(threadViewport(reopened)).toContainText(A(1), { timeout: 60_000 })
    await expect(threadViewport(reopened)).toContainText(U(2), { timeout: 60_000 })
    // The reopened tab re-attached to the live running turn while it is still streaming on the gateway.
    await expect(reopened.getByRole('button', { name: /Stop/i }).first()).toBeVisible({ timeout: 30_000 })

    holdReopen.open()
    await expect(threadViewport(reopened)).toContainText(`${A(2)} finished after reopen`, { timeout: 60_000 })
    await expect
      .poll(() =>
        reopenedWs.events.some(
          event => event.type === 'message.complete' && String(event.payload?.text ?? '').includes(A(2))
        )
      )
      .toBe(true)

    expect(await markerBubbleCount(reopened, U(1))).toBe(1)
    expect(await markerBubbleCount(reopened, A(1))).toBe(1)
    expect(await markerBubbleCount(reopened, U(2))).toBe(1)
    expect(await markerBubbleCount(reopened, A(2))).toBe(1)

    // Follow-up turn on the reopened tab confirms the session stays interactive.
    provider.script(U(3), [{ text: [`${A(3)} `, 'interactive ', 'after ', 'reopen'] }])
    await send(reopened, `${U(3)} follow up`, 'Enter', reopenedWs)
    await expect(threadViewport(reopened)).toContainText('interactive after reopen', { timeout: 60_000 })

    // A foreground network outage must preserve both the active reply and a separate unsent draft.
    const draft = `Unsent draft ${nonce}`
    provider.script(U(4), [{ holdAfterFirstChunk: holdOffline, text: [`${A(4)} `, 'finished after network change'] }])
    await send(reopened, `${U(4)} survive network change`, 'Enter', reopenedWs)
    await provider.streamStarted(U(4))
    await expect(threadViewport(reopened)).toContainText(A(4))
    await composer(reopened).fill(draft)

    const entry = () => reopened.locator('script[type="module"][src*="assets/"]').getAttribute('src')
    const oldEntry = await entry()
    if (servedDist && updateDist) {
      if (!oldEntry) {throw new Error('Expected a versioned entry module')}
      const workerUrl = `${origin}/notification-worker.js`
      const previousWorker = (await (await reopened.request.get(workerUrl)).body())
      const nextWorker = fs.readFileSync(path.join(updateDist, 'notification-worker.js'))
      expect(previousWorker.equals(nextWorker), 'updates must exercise two worker versions').toBe(false)
      const oldEntryBytes = await (await reopened.request.get(new URL(oldEntry, origin).href)).body()
      await reopened.evaluate(async () => {
        await navigator.serviceWorker.register('/notification-worker.js')
        await navigator.serviceWorker.ready
      })
      // Publish new assets and worker while keeping old chunks available. Index commits last.
      for (const item of fs.readdirSync(updateDist).filter(name => name !== 'index.html')) {
        fs.cpSync(path.join(updateDist, item), path.join(servedDist, item), { recursive: true })
      }
      fs.copyFileSync(path.join(updateDist, 'index.html'), path.join(servedDist, 'index.html'))
      const worker = await reopened.request.get(workerUrl)
      expect(worker.headers()['cache-control']).toContain('no-store')
      expect((await worker.body()).equals(nextWorker)).toBe(true)
      expect((await (await reopened.request.get(new URL(oldEntry, origin).href)).body()).equals(oldEntryBytes)).toBe(true)
      // Force Chrome to perform its normal worker update now, rather than waiting for its timer.
      expect(await reopened.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready
        const previous = reg.active
        await reg.update()
        const next = reg.installing ?? reg.waiting ?? reg.active
        if (!next || next === previous) {return false}
        if (next.state !== 'activated') {
          await new Promise<void>(resolve => next.addEventListener('statechange', () => {
            if (next.state === 'activated' || next.state === 'redundant') {resolve()}
          }))
        }
        return next.state === 'activated'
      })).toBe(true)
      const usage = reopened.getByTestId('usage-donut')
      await expect.poll(async () => {
        await reopened.evaluate(() => window.dispatchEvent(new Event('focus')))
        return (await usage.getAttribute('aria-label')) ?? ''
      }).toContain('Update available')
      await usage.click()
      await reopened.getByRole('button', { name: 'Reload to update' }).click()
      await expect(reopened.getByText('Finish the current turn or save your draft before updating.')).toBeVisible()
      await reopened.keyboard.press('Escape')
      expect(await entry()).toBe(oldEntry)
      await expect(composer(reopened)).toHaveText(draft)
    }

    await context.setOffline(true)
    await expect.poll(() => reopened.evaluate(() => navigator.onLine)).toBe(false)
    expect(proxy.dropAll()).toBeGreaterThanOrEqual(1)
    holdOffline.open()
    await expect.poll(() => provider.completions.some(c => c.marker === U(4) && c.finished)).toBe(true)
    await context.setOffline(false)
    await expect.poll(() => reopened.evaluate(() => navigator.onLine)).toBe(true)
    await expect(threadViewport(reopened)).toContainText(`${A(4)} finished after network change`)
    await expect(composer(reopened)).toHaveText(draft)
    expect(await markerBubbleCount(reopened, U(4))).toBe(1)
    expect(await markerBubbleCount(reopened, A(4))).toBe(1)
    await composer(reopened).fill('')
    if (servedDist && updateDist) {
      // Exercise the shipped component through the real renderer/gateway bridge.
      // Only the follow-up service responses are scripted; Retry must not send chat.
      let generations = 0
      let noSuggestions = false
      await context.route('**/api/plugins/next-prompt/**', async route => {
        const timestamp = Math.ceil(Date.now() / 1000)
        if (route.request().method() === 'POST') {
          generations += 1
          await route.fulfill({ json: { status: 'ready', timestamp, suggestions: [{ text: 'Check the result', timestamp }] } })
        } else {
          await route.fulfill({ json: { status: noSuggestions ? 'empty' : 'failed', timestamp, suggestions: [] } })
        }
      })
      await reopened.getByTestId('usage-donut').click()
      await reopened.getByRole('button', { name: 'Reload to update' }).click()
      await expect.poll(entry).not.toBe(oldEntry)
      await expect(threadViewport(reopened)).toContainText(`${A(4)} finished after network change`)
      expect(await markerBubbleCount(reopened, U(4))).toBe(1)
      expect(await markerBubbleCount(reopened, A(4))).toBe(1)
      await expect(reopened.getByText('Couldn’t load follow-up suggestions.')).toBeVisible()
      expect(generations).toBe(0)
      await reopened.getByRole('button', { name: 'Retry', exact: true }).click()
      await expect(reopened.getByRole('button', { name: 'Check the result' })).toBeVisible()
      await expect(reopened.getByRole('button', { name: 'Auto', exact: true })).toHaveAttribute('aria-pressed', 'false')
      expect(generations).toBe(1)
      expect((await renderedTranscript(reopened)).bubbles.some(bubble =>
        bubble.role === 'user' && bubble.text.includes('Check the result')
      )).toBe(false)
      noSuggestions = true
      provider.script(U(5), [{ text: [`${A(5)} no follow-up needed`] }])
      await send(reopened, `${U(5)} finish the test`, 'Enter', reopenedWs)
      await expect(threadViewport(reopened)).toContainText(A(5))
      await expect(reopened.getByText('No follow-up suggestions.', { exact: true })).toBeVisible()
      await expect(reopened.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
      expect(generations).toBe(1)
    }

    // Reload into the Portal presentation, then unfold without reloading. The docked
    // Sessions pane must sit beside Chat, not cover it; folding restores the drawer.
    const foldable = new URL(chatUrl)
    foldable.searchParams.set('shell', 'redesign')
    await reopened.goto(foldable.href)
    await expect(reopened.locator('html')).toHaveAttribute('data-shell', 'portal')
    await expect(composer(reopened)).toBeVisible({ timeout: 60_000 })
    const sessions = reopened.getByRole('region', { name: 'Agents', exact: true })
    await expect(sessions).toBeHidden()
    await composer(reopened).fill(draft)
    await reopened.setViewportSize({ width: 850, height: 844 })
    await expect(sessions).toBeVisible({ timeout: 15_000 })
    const sidebar = await sessions.boundingBox()
    const chat = await composer(reopened).boundingBox()
    if (!sidebar || !chat) {
      throw new Error('Expected visible Sessions and Chat bounds after unfolding')
    }
    expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(chat.x)
    await expect(threadViewport(reopened)).toContainText(A(3))
    await expect(composer(reopened)).toHaveText(draft)

    await reopened.setViewportSize({ width: 390, height: 844 })
    await expect(sessions).toBeHidden()
    await expect(composer(reopened)).toBeVisible({ timeout: 60_000 })
    await expect(threadViewport(reopened)).toContainText(A(3))
    await expect(composer(reopened)).toHaveText(draft)

    await reopened.setViewportSize({ width: 850, height: 844 })
    await reopened.getByRole('button', { name: 'Inbox', exact: true }).first().click()
    await expect(reopened).toHaveURL(/#\/inbox/)
    await expect(reopened.getByText('No results yet', { exact: true })).toBeVisible()
  } finally {
    holdBg.open()
    holdReopen.open()
    holdOffline.open()
    await browser?.close().catch(() => undefined)
    await proxy.close().catch(() => undefined)

    for (const proc of sandboxProcesses(sandbox)) {
      try {
        process.kill(proc.pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }

    await provider.close()
    sandbox.cleanup()
  }
})
