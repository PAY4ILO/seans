import { expect, test, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import express from 'express'

// 18 seconds from the synthetic sample.mp4, repackaged as three fMP4 segments.
const files = express()
files.get('/download', (_, res) => res.sendFile(join(import.meta.dirname, 'sample.webm')))
files.use('/hls', express.static(join(import.meta.dirname, 'hls'), {
  setHeaders: res => { res.setHeader('Access-Control-Allow-Origin', '*') },
}))
const server = createServer(files)
let origin: string
test.beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Нет порта тестового сервера')
  origin = 'http://127.0.0.1:' + addr.port
})
test.afterAll(() => { server.close() })

async function enter(page: Page, name: string, url = '/') {
  await page.goto(url)
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name)
}

for (const [path, duration] of [['/hls/film.m3u8?key=test', 18], ['/download?id=1', 75]] as const) {
  test('Запуск и перемотка для двоих · ' + path, async ({ page: host, browser }) => {
    const guest = await browser.newPage()
    try {
      await enter(host, 'Петя')
      await enter(guest, 'Ира', host.url())
      await host.getByTestId('add-video').click()
      await host.getByTestId('video-url').fill(origin + path)
      await host.getByTestId('submit-url').click()
      for (const page of [host, guest]) {
        await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.duration))
          .toBeCloseTo(duration, 0)
      }
      const current = () => guest.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)
      await host.getByTestId('play-toggle').click()
      await expect.poll(current).toBeGreaterThan(0.5)
      await host.getByTestId('play-toggle').click()
      await expect(guest.locator('video')).toHaveJSProperty('paused', true)
      await host.getByTestId('seek').click()
      await expect.poll(current).toBeCloseTo(duration / 2, 0)
      await host.getByTestId('play-toggle').click()
      await expect.poll(current).toBeGreaterThan(duration / 2 + 0.6)
    } finally { await guest.close() }
  })
}

type Capture = {
  mode: 'sound' | 'silent' | 'denied' | 'window' | 'monitor'
  tracks: MediaStreamTrack[]
  attempts: number
  audioRequested: boolean
}
type Instrumented = Window & { capture: Capture; peer?: RTCPeerConnection }

// Replace only the OS picker. The video/audio tracks, ICE, RTP and decoders are real.
function syntheticTab(page: Page, mode: Capture['mode']) {
  return page.addInitScript(mode => {
    const capture: Capture = { mode, tracks: [], attempts: 0, audioRequested: false }
    Object.assign(window, { capture })
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      value: async (options?: DisplayMediaStreamOptions) => {
        capture.attempts++
        capture.audioRequested = Boolean(options?.audio)
        if (capture.mode === 'denied') throw new DOMException('Отказ', 'NotAllowedError')
        const canvas = document.createElement('canvas')
        canvas.width = 320
        canvas.height = 180
        const ctx = canvas.getContext('2d')!
        const stream = canvas.captureStream(12)
        const video = stream.getVideoTracks()[0]
        const settings = video.getSettings.bind(video)
        const displaySurface = capture.mode === 'window' || capture.mode === 'monitor' ? capture.mode : 'browser'
        video.getSettings = () => ({ ...settings(), displaySurface })
        let frame = 0
        const draw = setInterval(() => {
          if (video.readyState === 'ended') return clearInterval(draw)
          ctx.fillStyle = '#303870'
          ctx.fillRect(0, 0, 320, 180)
          ctx.fillStyle = '#45ffd9'
          ctx.fillRect((frame++ * 9) % 280, 40, 40, 100)
        }, 75)
        if (capture.mode === 'sound' || capture.mode === 'monitor') {
          const audio = new AudioContext()
          const tone = audio.createOscillator()
          const output = audio.createMediaStreamDestination()
          tone.frequency.value = 350
          tone.connect(output)
          tone.start()
          await audio.resume()
          stream.addTrack(output.stream.getAudioTracks()[0])
          const cleanup = setInterval(() => {
            if (video.readyState === 'ended') {
              clearInterval(cleanup)
              void audio.close()
            }
          }, 150)
        }
        capture.tracks = stream.getTracks()
        return stream
      },
    })
  }, mode)
}

async function joinViewer(page: Page, name: string, url: string) {
  await page.addInitScript(() => {
    const Original = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Original {
      constructor(config?: RTCConfiguration) {
        super(config)
        Object.assign(window, { peer: this })
      }
    }
  })
  await enter(page, name, url)
  await expect(page.getByTestId('share-tab')).toBeHidden()
}

async function receiving(page: Page, sound: boolean) {
  await expect.poll(async () => {
    const start = page.getByTestId('start-viewing')
    if (await start.isVisible()) await start.click()
    return page.evaluate(async () => {
      const video = document.querySelector('video')
      const pc = (window as unknown as Instrumented).peer
      if (!pc || !video?.videoWidth || video.paused || pc.connectionState !== 'connected') return null
      const stats = await pc.getStats()
      let frames = 0
      let energy = 0
      stats.forEach(r => {
        if (r.type !== 'inbound-rtp') return
        if (r.kind === 'video') frames += r.framesDecoded
        if (r.kind === 'audio') energy += r.totalAudioEnergy
      })
      return { playing: frames > 2, sound: energy > 0 }
    })
  }, { timeout: 15000 }).toEqual({ playing: true, sound })
  await expect(page.getByTestId('share-stop')).toBeHidden()
}

test('Трансляция вкладки со звуком, поздний зритель, остановка', async ({ page: host, browser }) => {
  await syntheticTab(host, 'sound')
  const guest = await browser.newPage()
  const late = await browser.newPage()
  try {
    await enter(host, 'Вика')
    await joinViewer(guest, 'Юля', host.url())
    await host.getByTestId('share-tab').click()
    await expect(host.getByTestId('share-stop')).toBeVisible()
    expect(await host.evaluate(() => (window as unknown as Instrumented).capture.audioRequested)).toBe(true)
    await expect(host.locator('video')).toHaveJSProperty('muted', true)
    await receiving(guest, true)
    await joinViewer(late, 'Саша', host.url())
    await receiving(late, true)
    // Only the first guest switches. The other viewer stays on the direct stream.
    await guest.getByTestId('via-server').click()
    await expect.poll(async () => {
      const start = guest.getByTestId('start-viewing')
      if (await start.isVisible()) await start.click()
      return guest.locator('video').evaluate((v: HTMLVideoElement) =>
        v.src.startsWith('blob:') && v.currentTime > 0.3 && !v.paused)
    }, { timeout: 15_000 }).toBe(true)
    await expect(host.getByTestId('share-status')).toContainText('Через сервер: 1')
    await receiving(late, true)
    await guest.getByRole('button', { name: 'Попробовать напрямую' }).click()
    await receiving(guest, true)
    await expect(host.getByTestId('share-status')).not.toContainText('Через сервер')
    await host.getByTestId('share-stop').click()
    await expect.poll(() => host.evaluate(() =>
      (window as unknown as Instrumented).capture.tracks.map(t => t.readyState),
    )).toEqual(['ended', 'ended'])
    for (const page of [guest, late]) {
      await expect(page.getByTestId('share-status')).toBeHidden()
      await expect.poll(() => page.evaluate(() =>
        (window as unknown as Instrumented).peer?.connectionState,
      )).toBe('closed')
    }
  } finally { await Promise.all([guest.close(), late.close()]) }
})

test('Отдельное подтверждение экрана со звуком и завершение показа', async ({ page: host, browser }) => {
  await syntheticTab(host, 'monitor')
  const guest = await browser.newPage()
  try {
    await enter(host, 'Саша')
    await joinViewer(guest, 'Ира', host.url())
    await host.getByTestId('share-screen').click()
    await expect(host.getByTestId('confirm-screen')).toBeVisible()
    expect(await host.evaluate(() => (window as unknown as Instrumented).capture.attempts)).toBe(0)
    await host.getByTestId('confirm-screen').click()
    await expect(host.getByTestId('share-status')).toContainText('экран со звуком')
    await receiving(guest,true)
    await host.getByTestId('share-stop').click()
    await expect(guest.getByTestId('share-status')).toBeHidden()
    await expect.poll(() => host.evaluate(() =>
      (window as unknown as Instrumented).capture.tracks.every(t => t.readyState === 'ended'),
    )).toBe(true)
  } finally { await guest.close() }
})

test('Отказ в разрешении, работа чата и трансляция без аудиодорожки', async ({ page: host, browser }) => {
  await syntheticTab(host, 'denied')
  const guest = await browser.newPage()
  try {
    await enter(host, 'Света')
    await joinViewer(guest, 'Пётр', host.url())
    await host.getByTestId('share-tab').click()
    await expect.poll(() => host.evaluate(() => (window as unknown as Instrumented).capture.attempts)).toBe(1)
    await expect(host.getByTestId('share-tab')).toBeEnabled()
    await expect(host.getByTestId('share-stop')).toBeHidden()
    await guest.getByTestId('chat-input').fill('Чат работает')
    await guest.getByTestId('chat-input').press('Enter')
    await expect(host.getByText('Чат работает', { exact: true })).toBeVisible()
    // Choosing an entire window by mistake must not publish the captured track.
    await host.evaluate(() => { (window as unknown as Instrumented).capture.mode = 'window' })
    await host.getByTestId('share-tab').click()
    await expect.poll(() => host.evaluate(() =>
      (window as unknown as Instrumented).capture.tracks[0]?.readyState,
    )).toBe('ended')
    await expect(guest.getByTestId('share-status')).toBeHidden()
    await host.evaluate(() => { (window as unknown as Instrumented).capture.mode = 'silent' })
    await host.getByTestId('share-tab').click()
    await expect(host.getByTestId('share-no-audio')).toBeVisible()
    await receiving(guest, false)
    // Simulate the browser's own Stop sharing control.
    await host.evaluate(() => {
      const video = (window as unknown as Instrumented).capture.tracks[0]
      video.stop()
      video.dispatchEvent(new Event('ended'))
    })
    await expect(host.getByTestId('share-tab')).toBeEnabled()
    await expect(guest.getByTestId('share-status')).toBeHidden()
  } finally { await guest.close() }
})

for (const [mode, reason] of [
  ['sound', 'нет WebRTC у зрителя, вкладка со звуком'],
  ['silent', 'ICE не устанавливает связь, вкладка без звука'],
] as const) {
  test('Автоматический показ через сервер · ' + reason, async ({ page: host, browser }) => {
    await syntheticTab(host, mode)
    const guest = await browser.newPage()
    try {
      await guest.addInitScript(mode => {
        if (mode === 'sound') {
          Object.defineProperty(window, 'RTCPeerConnection', { value: undefined })
          return
        }
        // Keep real SDP negotiation but allow only TURN candidates with no TURN server.
        const Original = window.RTCPeerConnection
        window.RTCPeerConnection = class extends Original {
          constructor(config?: RTCConfiguration) {
            super({ ...config, iceTransportPolicy: 'relay', iceServers: [] })
            Object.assign(window, { peer: this })
          }
        }
      }, mode)
      await enter(host, 'Катя')
      await enter(guest, 'Дима', host.url())
      await host.getByTestId('share-tab').click()
      await expect(host.getByTestId('share-stop')).toBeVisible()

      // The recorder, Socket.IO transport, MediaSource and decoders are real.
      // An incoming WebRTC track, a poster or a frozen frame cannot pass.
      await expect.poll(async () => {
        const start = guest.getByTestId('start-viewing')
        if (await start.isVisible()) await start.click()
        return guest.evaluate(() => {
          const v = document.querySelector('video')
          if (!v?.src.startsWith('blob:') || v.srcObject !== null || v.paused || !v.videoWidth) return null
          const bytes = (v as HTMLVideoElement & { webkitAudioDecodedByteCount: number }).webkitAudioDecodedByteCount
          return bytes > 0
        })
      }, { timeout: 20_000 }).toBe(mode === 'sound')
      const current = () => guest.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)
      const first = await current()
      await expect.poll(current).toBeGreaterThan(first + 0.6)
      if (mode === 'silent') {
        await expect.poll(() => guest.evaluate(() =>
          (window as unknown as Instrumented).peer?.connectionState,
        )).toBe('closed')
      }

      await guest.getByTestId('chat-input').fill('Вижу вкладку')
      await guest.getByTestId('chat-input').press('Enter')
      await expect(host.getByText('Вижу вкладку', { exact: true })).toBeVisible()
      await host.getByTestId('share-stop').click()
      await expect(guest.getByTestId('share-status')).toBeHidden()
      await expect(guest.locator('video[src^="blob:"]')).toHaveCount(0)
      await expect.poll(() => host.evaluate(() =>
        (window as unknown as Instrumented).capture.tracks.every(t => t.readyState === 'ended'),
      )).toBe(true)
    } finally { await guest.close() }
  })
}
