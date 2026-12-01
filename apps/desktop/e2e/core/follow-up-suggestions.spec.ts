/**
 * Smart follow-up prompts, end to end, in the e2e sandbox (own home + scripted provider), never the live gateway:
 *
 *   real `next-prompt` plugin  →  post_llm_call hook / POST /generate  →  scripted model JSON
 *   →  GET /api/plugins/next-prompt/suggestion  →  chips under the reply  →  click → composer → send,
 *   and the Auto chain (first chip sent by itself, capped).
 *
 * The plugin is a user plugin, not part of this repo: it is copied from $NEXT_PROMPT_PLUGIN
 * (default ~/.hermes/plugins/next-prompt) into the sandbox home. Without it the spec skips, because the
 * route 404s by design when the plugin is absent (that is the sandbox 404 the layout audit saw).
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { expect, test } from '@playwright/test'

import { composer, createCoreSandbox, freePort, webappLaunchLink, writeProviderHome } from './harness'
import { startScriptedProvider } from './provider'

const PLUGIN_SRC = process.env.NEXT_PROMPT_PLUGIN || path.join(os.homedir(), '.hermes', 'plugins', 'next-prompt')
const CHIPS = '[data-slot="assistant-follow-up-suggestions"]'
const AUTO = '[data-slot="follow-up-auto-continue"]'
const lastUser = (body: any): string => {
  const users = (body?.messages ?? []).filter((m: any) => m?.role === 'user')
  const c = users.at(-1)?.content

  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p?.text ?? '').join('') : ''
}

test.skip(!fs.existsSync(path.join(PLUGIN_SRC, 'plugin.yaml')), `next-prompt plugin not found at ${PLUGIN_SRC}`)

test('follow-up suggestions work end to end (route, chips, click, auto chain)', async () => {
  test.setTimeout(240_000)
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox('followup')
  writeProviderHome(sandbox.hermesHome, provider.url, 'plugins:\n  enabled:\n    - next-prompt\n')

  fs.cpSync(PLUGIN_SRC, path.join(sandbox.hermesHome, 'plugins', 'next-prompt'), {
    recursive: true,
    filter: src => !/__pycache__|[\\/]tests([\\/]|$)|\.git([\\/]|$)/.test(src)
  })

  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({ executablePath: process.env.HERMES_E2E_CHROMIUM || undefined, args: ['--no-sandbox'] })

  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await ctx.newPage()
    const routes: { method: string; path: string; status: number }[] = []

    page.on('response', r => {
      const u = new URL(r.url())

      if (u.pathname.startsWith('/api/plugins/next-prompt/')) {
        routes.push({ method: r.request().method(), path: u.pathname, status: r.status() })
      }
    })

    await page.goto(webappLaunchLink(sandbox))
    await composer(page).waitFor({ state: 'visible', timeout: 240_000 })

    const send = async (text: string) => {
      const box = composer(page)
      await box.click()
      await box.fill(text)
      await page.locator('[data-slot="composer-root"] button[type="submit"]').click({ timeout: 15_000 })
    }

    const chipButtons = () => page.locator(`${CHIPS} button:not(${AUTO})`)

    // Turn 1: a normal reply; the model is then asked for three follow-ups.
    provider.script('U1-fu', [{ text: ['ALPHA-REPLY: the alpha module parses input and emits tokens. ', 'Ask what to look at next.'] }])

    provider.scriptPrompt(
      'chips-1',
      'ALPHA-REPLY',
      [{ text: [JSON.stringify(['Explain the tokenizer in more detail', 'Show a worked example of alpha', 'Compare alpha with beta'])] }],
      { beatMarker: true }
    )

    await send('U1-fu tell me about the alpha module')
    await expect(chipButtons()).toHaveCount(3, { timeout: 90_000 })

    await expect(chipButtons()).toHaveText([
      'Explain the tokenizer in more detail',
      'Show a worked example of alpha',
      'Compare alpha with beta'
    ])

    // The plugin route is mounted and answered: never a 404.
    expect(routes.length, 'the client called the next-prompt routes').toBeGreaterThan(0)
    expect(routes.filter(r => r.status === 404), 'next-prompt routes must not 404').toEqual([])
    expect(routes.some(r => r.path.endsWith('/suggestion') && r.status === 200)).toBe(true)

    // Clicking a chip composes it (not sends it), then sending it is an ordinary turn.
    // Scripts exist BEFORE the turn that triggers them: the hook's model call fires the moment the reply settles.
    provider.script('U2-fu', [{ text: ['BETA-REPLY: here is the worked example. ', 'Anything else?'] }])

    provider.scriptPrompt(
      'chips-2',
      'BETA-REPLY',
      [{ text: [JSON.stringify(['Now explain the parser', 'List edge cases', 'Write a test for it'])] }],
      { beatMarker: true }
    )

    await chipButtons().nth(1).click()
    await expect(composer(page)).toContainText('Show a worked example of alpha')
    await composer(page).fill('U2-fu Show a worked example of alpha')
    await page.locator('[data-slot="composer-root"] button[type="submit"]').click()
    await expect.poll(() => provider.completions.some(c => lastUser(c.body).includes('Show a worked example of alpha')), { timeout: 60_000 }).toBe(true)

    // Chips are stored per session: a reload shows them again for the latest reply.
    await expect(chipButtons()).toHaveText(['Now explain the parser', 'List edge cases', 'Write a test for it'], { timeout: 90_000 })
    await page.reload()
    await composer(page).waitFor({ state: 'visible', timeout: 120_000 })
    await expect(chipButtons()).toHaveCount(3, { timeout: 90_000 })

    // Auto chain: the first chip is sent by itself after a short delay, up to the cap, then it stops.
    provider.script('U3-fu', [{ text: ['GAMMA-REPLY: done with that. '] }])
    provider.script('U4-fu', [{ text: ['DELTA-REPLY: step one handled. '] }])
    provider.script('U5-fu', [{ text: ['EPSILON-REPLY: step two handled. '] }])
    provider.script('U6-fu', [{ text: ['ZETA-REPLY: step three handled. '] }])
    provider.script('U7-fu', [{ text: ['ETA-REPLY: this must never be requested. '] }])

    for (const [reply, next] of [
      ['GAMMA-REPLY', 'U4-fu continue with step one'],
      ['DELTA-REPLY', 'U5-fu continue with step two'],
      ['EPSILON-REPLY', 'U6-fu continue with step three'],
      ['ZETA-REPLY', 'U7-fu continue with step four']
    ] as const) {
      provider.scriptPrompt(`chips-${reply}`, reply, [{ text: [JSON.stringify([next, 'Something else entirely', 'Stop here'])] }], { beatMarker: true })
    }

    await chipButtons().first().waitFor({ state: 'visible', timeout: 30_000 })
    await page.locator(AUTO).click()
    await expect(page.locator(AUTO)).toHaveAttribute('aria-pressed', 'true')
    await send('U3-fu wrap this up')

    await expect
      .poll(() => provider.completions.some(c => lastUser(c.body).includes('U6-fu continue with step three')), { timeout: 150_000 })
      .toBe(true)

    // Three auto steps (U4, U5, U6) is the cap: the fourth suggestion is never sent on its own.
    await page.waitForTimeout(6_000)
    expect(provider.completions.some(c => lastUser(c.body).includes('U7-fu continue with step four'))).toBe(false)
    expect(routes.filter(r => r.status >= 500), 'no 5xx from the plugin').toEqual([])
    expect(routes.filter(r => r.status === 404), 'still no 404').toEqual([])
  } finally {
    await browser.close()
    await provider.close()
    sandbox.cleanup()
  }
})
