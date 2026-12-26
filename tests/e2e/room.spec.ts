import { test, expect, type Page } from '@playwright/test'
import express from 'express'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'

// Synthetic FFmpeg testsrc clips, 160×90 at 5 fps (H.264/MP4 90 s, VP8/WebM 75 s).
// Test a separate origin, including byte ranges, without any external media host.
const fixtures = express()
for (const name of ['sample.mp4', 'sample.webm']) {
  fixtures.get('/' + name, (_, res) => res.sendFile(join(import.meta.dirname, name)))
}
const server = createServer(fixtures)
let origin: string
test.beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture port')
  origin = 'http://127.0.0.1:' + address.port
})
test.afterAll(() => { server.close() })

async function enter(page: Page, name: string, url = '/') {
  await page.goto(url)
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page).toHaveURL(/\/room\/[\w-]+$/)
  await expect(page.getByTestId('members')).toContainText(name)
}

async function submit(page: Page, file: string) {
  await page.getByTestId('video-url').fill(origin + '/' + file)
  await page.getByTestId('submit-url').click()
}

async function message(sender: Page, receiver: Page, text: string) {
  const input = sender.getByTestId('chat-input')
  await input.fill(text)
  await input.press('Enter')
  await expect(receiver.getByText(text, { exact: true })).toBeVisible()
}

const video = (page: Page) => page.locator('video')
const position = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
async function synced(host: Page, guest: Page, paused = false) {
  for (const page of [host, guest]) {
    await expect(video(page)).toHaveJSProperty('paused', paused)
  }
  await expect.poll(async () => {
    const [a, b] = await Promise.all([position(host), position(guest)])
    return Math.abs(a - b)
  }).toBeLessThan(paused ? 0.1 : 0.5)
}

test('Приглашение, MP4, чат, права, пауза, перемотка, поздний вход и восстановление', async ({ page: host, browser }) => {
  await enter(host, 'Саша')
  await host.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await host.getByTestId('invite').click()
  await expect.poll(() => host.evaluate(async () =>
    (await navigator.clipboard.readText()) === location.href)).toBe(true)

  // Separate contexts have independent cookies, storage, sockets and player clocks.
  const guest = await browser.newPage()
  let drop: () => Promise<unknown>
  await guest.routeWebSocket(/\/socket\.io\//, ws => {
    const upstream = ws.connectToServer()
    drop = () => Promise.all([upstream.close(), ws.close()])
  })
  await enter(guest, 'Лера', host.url())
  await expect(host.getByTestId('members')).toContainText('Лера')
  await message(guest, host, 'Я здесь!')
  await message(host, guest, 'Начинаем')
  await host.getByTestId('add-video').click()
  await submit(host, 'sample.mp4?ticket=example')
  for (const page of [host, guest]) await expect(video(page)).toHaveJSProperty('duration', 90)
  await expect(guest.getByTestId('play-toggle')).toBeDisabled()
  await expect(guest.getByTestId('seek')).toBeDisabled()
  await expect(guest.getByTestId('add-video')).toBeHidden()
  const play = host.getByTestId('play-toggle')
  await play.click()
  await expect.poll(() => position(guest)).toBeGreaterThan(0.5)
  await synced(host, guest)
  await play.click()
  await synced(host, guest, true)
  await host.getByTestId('seek').click()
  await expect.poll(() => position(guest)).toBeGreaterThan(43)
  await synced(host, guest, true)
  await play.click()
  await expect.poll(() => position(guest)).toBeGreaterThan(46)

  const late = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true })
  await enter(late, 'Оля', host.url())
  await expect.poll(() => position(late)).toBeGreaterThan(46)
  await synced(host, late)
  await expect(late.getByText('Начинаем', { exact: true })).toBeVisible()
  await late.getByTestId('catch-up').click()
  await synced(host, late)
  // A moderate local drift should slow this viewer down, not seek repeatedly.
  await video(late).evaluate((v: HTMLVideoElement) => { v.currentTime += 0.55 })
  await expect.poll(() => video(late).evaluate((v: HTMLVideoElement) => v.playbackRate)).toBeLessThan(1)
  await late.getByTestId('catch-up').click()
  await synced(host, late)
  await late.close()
  await expect(host.getByTestId('members')).not.toContainText('Оля')

  // Chromium's offline switch alone can leave existing WebSockets alive.
  await expect.poll(() => typeof drop).toBe('function')
  await guest.context().setOffline(true)
  await drop!()
  await expect(host.getByTestId('members')).not.toContainText('Лера')
  await video(host).hover({ force: true })
  const seek = host.getByTestId('seek')
  const width = await seek.evaluate(el => el.clientWidth)
  await seek.click({ position: { x: width * 0.75, y: 4 } })
  await expect.poll(() => position(host)).toBeGreaterThan(63)
  await guest.context().setOffline(false)
  await expect(host.getByTestId('members')).toContainText('Лера')
  await expect.poll(() => position(guest)).toBeGreaterThan(61)
  await synced(host, guest)
  await host.reload()
  await expect(play).toBeEnabled()
  await synced(host, guest)
  await host.getByTestId('transfer').click()
  await host.getByTestId('confirm-transfer').click()
  await expect(play).toBeDisabled()
  await guest.getByTestId('play-toggle').click()
  await synced(host, guest, true)
  await guest.close()
})

test('Недопустимый URL, ошибка 404, WebM и ручной запуск при блокировке автозапуска', async ({ page: host, browser }) => {
  await enter(host, 'Саша')
  const guest = await browser.newPage()
  await enter(guest, 'Лера', host.url())
  await host.getByTestId('add-video').click()
  await submit(host, 'watch?id=42')
  await expect(host.getByRole('alert')).toContainText(/mp4/i)
  await submit(host, 'missing.mp4')
  await expect(guest.getByText(/Видео недоступно|Загрузка прервалась/)).toBeVisible()
  await host.getByTestId('add-video').click()
  await submit(host, 'sample.webm')
  for (const page of [host, guest]) await expect(video(page)).toHaveJSProperty('duration', 75)
  // Simulate the autoplay policy once. All subsequent calls use the real decoder.
  await guest.evaluate(() => {
    const original = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = () => {
      HTMLMediaElement.prototype.play = original
      return Promise.reject(new DOMException('Autoplay', 'NotAllowedError'))
    }
  })
  await host.getByTestId('play-toggle').click()
  await expect(guest.getByTestId('start-viewing')).toBeVisible()
  await host.getByTestId('seek').click()
  await guest.getByTestId('start-viewing').click()
  await expect.poll(() => position(guest)).toBeGreaterThan(29)
  await synced(host, guest)
  await guest.close()
})

test('Локальные копии, предупреждение о разной длине и воспроизведение из blob', async ({ page: host, browser }) => {
  await enter(host, 'Саша')
  const guest = await browser.newPage()
  await enter(guest, 'Лера', host.url())
  await host.getByTestId('add-video').click()
  await host.getByTestId('local-tab').click()
  const clip = join(import.meta.dirname, 'sample.webm')
  await host.getByTestId('local-file').setInputFiles(clip)
  await expect(video(host)).toHaveJSProperty('duration', 75)
  await guest.getByTestId('local-file').setInputFiles(join(import.meta.dirname, 'sample.mp4'))
  await expect(guest.getByTestId('mismatch')).toBeVisible()
  await guest.getByTestId('local-file').setInputFiles(clip)
  await expect(video(guest)).toHaveJSProperty('duration', 75)
  await expect(guest.getByTestId('mismatch')).toBeHidden()
  for (const page of [host, guest]) await expect(video(page)).toHaveAttribute('src', /^blob:/)
  await guest.getByLabel('Громкость').fill('0.3')
  await expect(video(guest)).toHaveJSProperty('volume', 0.3)
  await expect(video(host)).toHaveJSProperty('volume', 0.8)
  await guest.locator('input[accept*=".vtt"]').setInputFiles({
    name: 'test.vtt', mimeType: 'text/vtt',
    buffer: Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:15.000\nПроверка\n'),
  })
  await expect.poll(() => video(guest).evaluate((v: HTMLVideoElement) =>
    v.textTracks[0]?.cues?.length)).toBe(1)
  await expect(host.locator('track')).toHaveCount(0)
  await guest.getByTitle('Во весь экран').click()
  await expect(guest.getByTitle('Свернуть')).toBeVisible()
  await expect(host.getByTitle('Во весь экран')).toBeVisible()
  await guest.getByTitle('Свернуть').click()
  await host.getByTestId('play-toggle').click()
  await expect.poll(() => position(guest)).toBeGreaterThan(0.5)
  await synced(host, guest)
  await guest.close()
})

// Observe real peer stats and microphone tracks without changing the WebRTC flow.
function observeVoice(page: Page) {
  return page.addInitScript(() => {
    const Original = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Original {
      constructor(config?: RTCConfiguration) {
        super(config)
        Object.assign(window, { peer: this })
      }
    }
  })
}
function voiceStats(page: Page) {
  return page.evaluate(async () => {
    const pc = (window as Window & { peer?: RTCPeerConnection }).peer
    if (!pc) return null
    const reports = await pc.getStats()
    let energy = 0
    reports.forEach(stat => {
      if (stat.type === 'inbound-rtp' && stat.kind === 'audio') energy += stat.totalAudioEnergy
    })
    return {
      connected: pc.connectionState === 'connected',
      mic: pc.getSenders().find(s => s.track?.kind === 'audio')?.track?.enabled,
      audio: energy > 0,
    }
  })
}

test('WebRTC с двумя виртуальными микрофонами, приём звука в обе стороны и выход', async ({ page: host, browser }) => {
  const guest = await browser.newPage()
  await Promise.all([host, guest].map(observeVoice))
  await enter(host, 'Саша')
  await enter(guest, 'Лера', host.url())
  for (const page of [host, guest]) {
    await page.getByTestId('voice-join').click()
    await expect(page.getByTestId('voice-toggle')).toBeEnabled()
  }
  for (const page of [host, guest]) {
    await expect(page.getByTestId('voice-status')).toContainText('На связи')
    await expect.poll(() => voiceStats(page)).toMatchObject({ connected: true, mic: false })
  }
  for (const [speaker, listener] of [[guest, host], [host, guest]]) {
    await speaker.getByTestId('voice-toggle').click()
    await expect.poll(() => voiceStats(speaker)).toMatchObject({ mic: true })
    await expect.poll(() => voiceStats(listener)).toMatchObject({ audio: true })
    await speaker.getByTestId('voice-toggle').click()
    await expect.poll(() => voiceStats(speaker)).toMatchObject({ mic: false })
  }
  await guest.getByTestId('voice-leave').click()
  await expect(host.locator('audio')).toHaveCount(0)
  await expect(guest.getByTestId('voice-join')).toBeVisible()
  await host.getByTestId('voice-leave').click()
  await guest.close()
})

test('Чат и видео работают без доступа к микрофону', async ({ page: host, browser }) => {
  await enter(host, 'Саша')
  const guest = await browser.newPage()
  await guest.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined })
  })
  await enter(guest, 'Лера', host.url())
  await guest.getByTestId('voice-join').click()
  await expect(guest.getByText(/Голосовая связь недоступна/)).toBeVisible()
  await message(guest, host, 'Смотрю без микрофона')
  await host.getByTestId('add-video').click()
  await submit(host, 'sample.webm')
  await host.getByTestId('play-toggle').click()
  await expect.poll(() => position(guest)).toBeGreaterThan(0.5)
  await synced(host, guest)
  await guest.close()
})

test('Шесть участников в голосе и седьмой в текстовом чате', async ({ page: host, browser }) => {
  test.setTimeout(90000)
  await enter(host, 'Аня')
  const guests: Page[] = []
  try {
    for (const name of ['Глеб', 'Вера', 'Кирилл', 'Алиса', 'Федя', 'Лев']) {
      const page = await browser.newPage()
      guests.push(page)
      await enter(page, name, host.url())
    }
    const peers = [host, ...guests.slice(0, 5)]
    await Promise.all(peers.map(page => page.getByTestId('voice-join').click()))
    for (const page of peers) {
      await expect(page.getByTestId('voice-status')).toContainText('На связи · 6/6', { timeout: 25000 })
      await expect(page.locator('audio')).toHaveCount(5)
    }
    const last = guests[5]
    await last.getByTestId('voice-join').click()
    await expect(last.getByRole('alert')).toContainText('уже 6')
    await message(last, host, 'Седьмой тоже здесь')
    await host.getByTestId('voice-leave').click()
    await last.getByTestId('voice-join').click()
    await expect(last.getByTestId('voice-status')).toContainText('На связи · 6/6')
  } finally {
    await Promise.all(guests.map(page => page.close()))
  }
})
