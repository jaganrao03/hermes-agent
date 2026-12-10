import { expect, type Page, test } from '@playwright/test'

import { composer, webappLaunchLink, withWebapp } from './harness'

const android = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36'
}

const invokeReturn = {
  keyboard: async (page: Page) => { await page.keyboard.press('Enter') },
  beforeinput: async (page: Page) => {
    await composer(page).evaluate(el => el.dispatchEvent(new InputEvent('beforeinput', {
      bubbles: true, cancelable: true, inputType: 'insertParagraph'
    })))
  },
  composition: async (page: Page) => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: 'word', selectionStart: 4, selectionEnd: 4 })
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
    await cdp.send('Input.dispatchKeyEvent', { ...key, type: 'keyDown' })
    await cdp.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' })
    await cdp.detach()
  }
}

for (const [shape, pressReturn] of Object.entries(invokeReturn)) {
  test(`Android Return (${shape}) preserves the draft and starts a line`, async () => {
    await withWebapp(`classic-return-${shape}`, async (sandbox, provider, browser) => {
      const context = await browser.newContext(android)
      try {
        const page = await context.newPage()
        await page.goto(webappLaunchLink(sandbox))
        const editor = composer(page)
        await expect(editor).toBeVisible()
        await editor.tap()
        await page.keyboard.type('line one')
        await expect(editor).toHaveText('line one')
        await pressReturn(page)
        const editorText = () => editor.evaluate(el => (el as HTMLElement).innerText.replace(/\n+$/, ''))
        const hasNewline = () => editor.evaluate(el => (el as HTMLElement).innerText.includes('\n'))
        await expect.poll(hasNewline, { message: 'Return did not insert a line break in the live draft', timeout: 5_000 }).toBe(true)
        await page.keyboard.type('line two')
        const sent = shape === 'composition' ? 'line oneword\nline two' : 'line one\nline two'
        await expect.poll(editorText).toBe(sent)
        await expect(page.locator('[data-slot="aui_user-message-root"]')).toHaveCount(0)
        if (shape === 'keyboard') {
          provider.scriptPrompt('return-wire', sent, [{ text: ['Multiline prompt received.'] }])
          await page.getByRole('button', { name: 'Send', exact: true }).tap()
          await expect(page.getByText('Multiline prompt received.', { exact: true })).toBeVisible({ timeout: 20_000 })
          const request = provider.completions.find(completion => completion.marker === 'return-wire')
          expect(request?.body.messages.findLast((message: { role: string }) => message.role === 'user').content).toBe(sent)
          await expect(editor).toBeEmpty()
        }
      } finally {
        await context.close()
      }
    })
  })
}
