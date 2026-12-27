import { expect, test, type Page } from '@playwright/test'

type Mode = 'normal' | 'unavailable' | 'blocked'
type Probe = { mic?: MediaStreamTrack; frames: number }
type Observed = Window & { voiceProbe: Probe }

// Keep real microphone capture, the audio worklet, Socket.IO and Web Audio
// playback. Count non-silent PCM frames only when scheduled for playback.
function observeVoice(page: Page, mode: Mode) {
  return page.addInitScript(mode => {
    const probe: Probe = { frames: 0 }
    Object.assign(window, { voiceProbe: probe })
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await capture(constraints)
      probe.mic = stream.getAudioTracks()[0]
      return stream
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args)
      const buffer = this.buffer
      if (this.context.state === 'running' && buffer?.sampleRate === 16000 && buffer.length === 640 &&
          buffer.getChannelData(0).some(sample => Math.abs(sample) > 0.001)) probe.frames++
    }
    if (mode === 'unavailable') {
      Object.defineProperty(window, 'RTCPeerConnection', { value: undefined })
    } else if (mode === 'blocked') {
      const Original = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Original {
        constructor(config?: RTCConfiguration) {
          super({ ...config, iceTransportPolicy: 'relay', iceServers: [] })
        }
      }
    }
  }, mode)
}

function stats(page: Page) {
  return page.evaluate(() => {
    const { mic, frames } = (window as unknown as Observed).voiceProbe
    return { frames, enabled: mic?.enabled, state: mic?.readyState }
  })
}

async function enter(page: Page, url: string, name: string) {
  await page.goto(url, { timeout: 90000 })
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name, { timeout: 90000 })
  await page.getByTestId('voice-join').click()
  await expect(page.getByTestId('voice-toggle')).toHaveAttribute('aria-pressed', 'false', { timeout: 15000 })
}

for (const [mode, reason] of [
  ['unavailable', 'WebRTC недоступен'],
  ['blocked', 'ICE не устанавливает связь'],
] as const) {
  test('Автоматический голос через сервер · ' + reason, async ({ page: host, browser }) => {
    test.setTimeout(180000)
    const guest = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    try {
      await observeVoice(host, 'normal')
      await observeVoice(guest, mode)
      await enter(host, './', 'Лена')
      await enter(guest, host.url(), 'Иван')
      for (const page of [host, guest]) {
        await expect(page.getByTestId('voice-via-server')).toBeVisible({ timeout: 25000 })
        await expect(page.getByTestId('voice-status')).toContainText('На связи')
        expect(await stats(page)).toEqual({ frames: 0, enabled: false, state: 'live' })
      }
      for (const [speaker, listener] of [[host, guest], [guest, host]]) {
        const before = (await stats(listener)).frames
        const own = (await stats(speaker)).frames
        const toggle = speaker.getByTestId('voice-toggle')
        await toggle.click()
        await expect.poll(() => stats(speaker)).toMatchObject({ enabled: true })
        await expect.poll(async () => (await stats(listener)).frames, { timeout: 20000 })
          .toBeGreaterThanOrEqual(before + 3)
        // The other microphone stayed muted, including after switching speakers.
        expect((await stats(speaker)).frames).toBe(own)
        await toggle.click()
        await expect.poll(() => stats(speaker)).toMatchObject({ enabled: false })
        await expect(listener.getByTestId('members').getByLabel('Микрофон выключен')).toHaveCount(2)
      }
      await guest.getByTestId('voice-leave').click()
      await expect(guest.getByTestId('voice-join')).toBeVisible()
      await expect(host.getByTestId('voice-via-server')).toBeHidden()
      await expect.poll(() => stats(guest)).toMatchObject({ state: 'ended' })
      await host.getByTestId('voice-leave').click()
      await expect.poll(() => stats(host)).toMatchObject({ state: 'ended' })
    } finally { await guest.close() }
  })
}
