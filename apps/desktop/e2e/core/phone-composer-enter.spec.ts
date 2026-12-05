/**
 * The phone's Enter, in a real Chromium with an Android user agent.
 *
 * A soft keyboard does not deliver Enter the way a hardware one does: Android
 * routes it through the IME, so the composer may see keyCode 229, may see it
 * mid-composition, and may see no keydown at all. Chrome is free to announce the
 * edit and never make it, which is why Enter looked dead on a phone while every
 * jsdom test passed.
 *
 * This spec drives the built Webapp against the e2e sandbox gateway and asserts
 * the line actually appears — including the case Chrome leaves alone (Enter
 * during a composition), which is the one that broke.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

import { type Browser, chromium, expect, type Page, test } from '@playwright/test'

import {
  composer,
  createCoreSandbox,
  freePort,
  sandboxProcesses,
  waitForPageInteractive,
  webappLaunchLink,
  writeProviderHome
} from './harness'
import { startScriptedProvider } from './provider'

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'

/**
 * What the composer would send. innerText turns blocks and <br>s into \n and then
 * adds a trailing one for the last block, so the fold of trailing blanks is the
 * document's own text, not a line the user typed.
 */
async function editorText(page: Page): Promise<string> {
  return composer(page).evaluate(el => (el as HTMLElement).innerText.replace(/\u00a0/g, ' ').replace(/\n+$/, ''))
}

/**
 * How many lines the text actually occupies on screen. A Range over the whole
 * editor returns one rect per rendered line box, which is what the phone user
 * sees — the caret rect is not, because Chrome reports the boundary position of
 * a collapsed range in ways that do not track the line.
 */
async function visualLines(page: Page): Promise<number> {
  return composer(page).evaluate(el => {
    const range = document.createRange()

    range.selectNodeContents(el)

    return Array.from(range.getClientRects()).filter(rect => rect.height > 0).length
  })
}

/** Enter as a hardware keyboard sends it: keydown, nothing else. */
async function pressEnter(page: Page) {
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
}

/**
 * Enter as Android sends it. imeSetComposition starts a real composition, then
 * the key arrives with isComposing set — the exact shape that made Chrome insert
 * nothing at all on the phone.
 */
async function pressEnterDuringComposition(page: Page, preedit = 'wor') {
  const cdp = await page.context().newCDPSession(page)

  await cdp.send('Input.imeSetComposition', { text: preedit, selectionStart: preedit.length, selectionEnd: preedit.length })
  await page.waitForTimeout(80)
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  })
  // The composer tops up after 150ms if the keyboard delivered no line.
  await page.waitForTimeout(500)
}

interface PhoneSurface {
  ctx: Awaited<ReturnType<Browser['newContext']>>
  page: Page
  close: () => Promise<void>
}

/** A sandbox gateway and a phone-shaped Chromium pointed at its built webapp. */
async function openPhone(label: string, query = ''): Promise<PhoneSurface> {
  const provider = await startScriptedProvider()
  const sandbox = createCoreSandbox(label)
  writeProviderHome(sandbox.hermesHome, provider.url)
  const port = await freePort()
  fs.appendFileSync(path.join(sandbox.hermesHome, 'config.yaml'), `\nwebapp:\n  enabled: true\n  port: ${port}\n`)

  const browser = await chromium.launch({
    executablePath: process.env.HERMES_E2E_CHROMIUM || undefined,
    args: ['--no-sandbox']
  })

  const link = new URL(webappLaunchLink(sandbox))

  if (query) {
    link.searchParams.set(query.split('=')[0], query.split('=')[1] ?? '1')
  }

  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: ANDROID_UA
  })

  const page = await ctx.newPage()

  await page.goto(link.toString())
  await expect(composer(page)).toBeVisible({ timeout: 240_000 })

  await waitForPageInteractive(page)

  return {
    ctx,
    page,
    close: async (): Promise<void> => {
      await browser.close().catch(() => undefined)

      for (const proc of sandboxProcesses(sandbox)) {
        try {
          process.kill(proc.pid, 'SIGKILL')
        } catch {
          // already gone
        }
      }

      await provider.close()
      sandbox.cleanup()
    }
  }
}

test('phone Enter inserts a line, not a send', async () => {
  test.setTimeout(600_000)

  const surface = await openPhone('phone-enter')
  const { page } = surface

  try {

    await composer(page).click()
    await page.keyboard.type('hello')
    expect(await editorText(page)).toBe('hello')

    const linesAtStart = await visualLines(page)

    expect(linesAtStart, 'typing did not start on one line').toBe(1)

    // 1. A hardware-shaped Enter, on a phone surface, extends the draft instead
    //    of sending it. Pressing Enter must not clear the composer.
    await pressEnter(page)
    expect(await editorText(page), 'the draft was sent instead of extended').toBe('hello')

    // 2. The line is really there: the next word lands on it, under the first.
    await page.keyboard.type('second')
    expect(await editorText(page), 'Enter did not open a line').toBe('hello\nsecond')
    expect((await editorText(page)).split('\n').length).toBe(linesAtStart + 1)
    // More rendered lines than we started with: the break is on screen, not just
    // in the text model. The count is not exact — a trailing empty block keeps its
    // own line box — so this is a growth check, not an equality.
    expect(await visualLines(page), 'the new line was not rendered').toBeGreaterThan(linesAtStart)

    // 3. Enter the IME owns. Chrome fires no beforeinput and makes no edit here,
    //    so the composer has to add the line itself or the key does nothing —
    //    this is the shape the phone reported as "Enter does nothing".
    await pressEnterDuringComposition(page)
    await page.keyboard.type('x')

    const composed = await editorText(page)

    // The preedit survives (a line that costs the last word is not a fix) and
    // what is typed after it starts a new line.
    expect(composed, 'the composition preedit was lost').toContain('wor')
    expect(composed.split('\n').pop(), `after composition Enter: ${JSON.stringify(composed)}`).toBe('x')
    expect(await visualLines(page), 'composition Enter did not add a rendered line').toBeGreaterThan(linesAtStart + 1)
  } finally {
    await surface.close()
  }
})

test('the diagnostics overlay shows what the keyboard sent', async () => {
  test.setTimeout(600_000)

  const { page, close } = await openPhone('phone-keylog')

  try {
    // The overlay is what a phone is asked to read back, so verify the way it is
    // actually reached: sign in, then reload with the flag. A flag carried on the
    // first, unauthenticated request is lost by the login redirect.
    const flagged = new URL(page.url())

    flagged.searchParams.set('debugkeys', '1')
    await page.goto(flagged.toString())
    await expect(composer(page)).toBeVisible({ timeout: 120_000 })

    await composer(page).click()
    await page.keyboard.type('hi')
    await pressEnter(page)
    await pressEnterDuringComposition(page)

    const overlay = page.locator('#hermes-composer-key-log')

    await expect(overlay).toBeVisible({ timeout: 30_000 })

    const logged = (await overlay.textContent()) ?? ''

    expect(logged, `overlay text: ${JSON.stringify(logged)}`).toContain('kd key=Enter')
    expect(logged, `overlay text: ${JSON.stringify(logged)}`).toContain('bi type=')
  } finally {
    await close()
  }
})