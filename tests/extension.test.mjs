// Run with Node against a running Seans server. Install Playwright's full
// Chromium first. The empty profile path creates a disposable browser profile.
import { chromium, expect as baseExpect } from '@playwright/test'
import { test } from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import express from 'express'

const expect = baseExpect.configure({ timeout: 15_000 })
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:3000'
const extension = join(import.meta.dirname, '..', 'extension')
const title = 'Seans Test Film'

async function enter(page, url, name) {
  await page.goto(url)
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name)
}

test('MV3 · гостю нужна выдача прав для паузы и продолжения фильма в исходной вкладке', { timeout: 100_000 }, async t => {
  const fixture = express()
  fixture.get('/film', (_, res) => res.send(`<!doctype html>
    <meta charset="utf-8"><title>${title}</title>
    <button onclick="document.querySelector('video').play()">Play</button>
    <video src="/film.webm" width="640" height="360" controls loop playsinline></video>`))
  fixture.get('/film.webm', (_, res) => res.sendFile(join(import.meta.dirname, 'e2e', 'sample.webm')))
  const server = createServer(fixture)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const filmURL = 'http://127.0.0.1:' + server.address().port + '/film'

  // Only the named fixture tab in this new browser is eligible. No fake
  // capture API, global screen selection, user profile or OS input is used.
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [
      '--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--auto-select-tab-capture-source-by-title=' + title,
    ],
  })
  t.after(async () => { await context.close() })
  context.setDefaultTimeout(15_000)
  const isExtension = worker => worker.url().startsWith('chrome-extension://')
  const worker = context.serviceWorkers().find(isExtension) ??
    await context.waitForEvent('serviceworker', { predicate: isExtension })
  const popupURL = new URL('/popup.html', worker.url()).href
  const host = context.pages()[0] || await context.newPage()
  await host.addInitScript(()=>window.addEventListener('message', e=>{if(e.data?.type==='seans:result')window.lastReply=e.data}))
  const film = await context.newPage()
  await film.goto(filmURL)
  await film.getByRole('button', { name: 'Play', exact: true }).click()
  const original = film.locator('video')
  await expect.poll(() => original.evaluate(v => v.currentTime)).toBeGreaterThan(0.25)
  await host.bringToFront()
  await enter(host, baseURL, 'Аня')
  await host.getByTestId('share-tab').click()
  await expect(host.getByTestId('share-stop')).toBeVisible()
  await expect.poll(() => host.locator('video').evaluate(v =>
    v.srcObject?.getVideoTracks()[0]?.getSettings().displaySurface,
  )).toBe('browser')

  // This viewer has a different profile and no extension.
  const viewer = await chromium.launch({ channel: 'chromium', headless: true })
  t.after(async () => { await viewer.close() })
  const guest = await viewer.newPage()
  guest.setDefaultTimeout(15_000)
  await enter(guest, host.url(), 'Иван')
  await expect.poll(async () => {
    const start = guest.getByTestId('start-viewing')
    if (await start.isVisible()) await start.click()
    return guest.locator('video').evaluate(v => v.videoWidth > 0 && !v.paused)
  }).toBe(true)

  // Exercise an actual low-frame-rate tab, including the server route in
  // a separate viewing window. Decoded metadata alone isn't a playing frame.
  await guest.getByTestId('via-server').click()
  await expect.poll(async () => {
    const start = guest.getByTestId('start-viewing')
    if (await start.isVisible()) await start.click()
    return guest.locator('video').evaluate(v => v.src.startsWith('blob:') &&
      !v.paused && v.readyState >= 2 && v.currentTime > 2)
  }).toBe(true)
  const viewing = guest.waitForEvent('popup')
  await guest.getByTestId('share-popout').click()
  const secondWindow = await viewing
  await expect.poll(() => secondWindow.locator('video').evaluate(v =>
    v.videoWidth > 0 && !v.paused && v.currentTime > 0.3)).toBe(true)
  await guest.bringToFront()

  // Run the real popup click handler while keeping the source tab selected
  // (a standalone extension page would otherwise report itself as active).
  const popup = await context.newPage()
  await popup.goto(popupURL)
  await film.bringToFront()
  await expect.poll(() => popup.evaluate(async () =>
    (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url,
  )).toBe(filmURL)
  const bind = popup.getByTestId('bind')
  await expect(bind).toBeEnabled()
  await bind.dispatchEvent('click')

  const hostControl = host.getByTestId('tab-toggle')
  const control = guest.getByTestId('tab-toggle')
  try {
    await expect(hostControl).toBeEnabled()
    await expect(control).toBeVisible()
  } catch (error) {
    t.diagnostic(JSON.stringify(await host.evaluate(()=>({reply:window.lastReply,handle:!!document.querySelector('video').srcObject?.getVideoTracks()[0]?.getCaptureHandle?.()}))))
    if (!popup.isClosed()) t.diagnostic('Окно расширения: ' + await popup.locator('body').innerText())
    throw error
  }
  await expect(control).toBeDisabled()
  await host.bringToFront()
  await host.getByTestId('permissions').click()
  await host.getByTestId('can-pause').click()
  await expect(host.getByTestId('can-pause')).toBeChecked()
  await host.locator('dialog[open] [aria-label="Закрыть"]').click()
  await expect(control).toBeEnabled()

  if (await original.evaluate(v => v.paused)) {
    await expect(control).toHaveAttribute('title', 'Воспроизвести')
    await control.click()
    await expect(original).toHaveJSProperty('paused', false)
  }
  await expect(control).toHaveAttribute('title', 'Пауза')
  await guest.locator('video').hover({ force: true })
  await control.click()
  await expect(original).toHaveJSProperty('paused', true)
  await expect(hostControl).toHaveAttribute('title', 'Воспроизвести')
  await expect(control).toHaveAttribute('title', 'Воспроизвести')
  const stoppedAt = await original.evaluate(v => v.currentTime)
  await control.click()
  await expect(original).toHaveJSProperty('paused', false)
  await expect.poll(() => original.evaluate(v => v.currentTime)).toBeGreaterThan(stoppedAt + 0.1)
  await expect(hostControl).toHaveAttribute('title', 'Пауза')
  await host.getByTestId('permissions').click()
  await host.getByTestId('can-pause').click()
  await expect(control).toBeDisabled()
  await host.locator('dialog[open] [aria-label="Закрыть"]').click()
  await host.getByTestId('share-stop').click()
  await expect(control).toBeHidden()
})
