import { expect, test, type Page } from '@playwright/test'

async function enter(page: Page, url: string, name: string) {
  await page.goto(url, { timeout: 90000 })
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name, { timeout: 90000 })
}

// Emulate only the Android WebView port. Screen decoding, audio scheduling,
// canvas capture and transport to the other user are the application code.
function attachAndroidPort(host: Page) {
  return host.evaluateHandle(() => {
    const { port1: native, port2: web } = new MessageChannel()
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const context = canvas.getContext('2d')!
    // Exactly 20 cycles at 500 Hz per 40 ms PCM16 packet, sampled at 48 kHz.
    const samples = Int16Array.from({ length: 1920 }, (_, i) =>
      Math.round(10000 * Math.sin(2 * Math.PI * i / 96)))
    const audio = 'a' + btoa(String.fromCharCode(...new Uint8Array(samples.buffer)))
    let timer = 0, frames = 0, acknowledged = 0, stopped = false
    native.onmessage = ({ data }) => {
      if (data === 'stop') {
        clearInterval(timer)
        stopped = true
      } else if (data === 'frameDone') {
        acknowledged++
      } else if (data === 'start') {
        native.postMessage('audio')
        timer = window.setInterval(() => {
          native.postMessage(audio)
          if (frames !== acknowledged) return
          context.fillStyle = '#12243c'
          context.fillRect(0, 0, 320, 180)
          context.fillStyle = '#40ffc8'
          context.fillRect((frames++ * 10) % 280, 40, 40, 100)
          native.postMessage('v' + canvas.toDataURL('image/jpeg').split(',')[1])
        }, 40)
      }
    }
    window.postMessage('seans:native', location.origin, [web])
    return {
      end() { clearInterval(timer); native.postMessage('end') },
      get stopped() { return stopped },
      get acknowledged() { return acknowledged },
    }
  })
}

test('Android WebView · показ экрана со звуком и завершение из приложения', async ({ browser, baseURL, page: viewer }) => {
  test.setTimeout(180000)
  const phone = await browser.newPage({
    baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 SeansAndroid/1.2',
  })
  try {
    await enter(phone, './', 'Лена')
    const bridge = await attachAndroidPort(phone)
    await enter(viewer, phone.url(), 'Иван')
    await phone.getByTestId('share-screen').click()
    await phone.getByTestId('confirm-screen').click()
    await expect(phone.getByTestId('share-stop')).toBeVisible({ timeout: 20000 })
    await expect.poll(async () => {
      const start = viewer.getByTestId('start-viewing')
      if (await start.isVisible()) await start.click()
      return viewer.evaluate(async () => {
        const video = document.querySelector('video')
        if (!video?.videoWidth || video.paused) return false
        const stream = video.srcObject instanceof MediaStream ? video.srcObject
          : (video as HTMLVideoElement & { captureStream(): MediaStream }).captureStream()
        if (!stream.getAudioTracks().length) return false
        const audio = new AudioContext()
        const analyser = audio.createAnalyser()
        audio.createMediaStreamSource(stream).connect(analyser)
        const pcm = new Float32Array(analyser.fftSize)
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        const positions = new Set<number>()
        let sound = false
        try {
          for (let i = 0; i < 20; i++) {
            await new Promise(resolve => setTimeout(resolve, 75))
            analyser.getFloatTimeDomainData(pcm)
            if (pcm.some(value => Math.abs(value) > 0.01)) sound = true
            context.drawImage(video, 0, 0, 32, 18)
            const row = context.getImageData(0, 9, 32, 1).data
            const green = row.findIndex((value, index) => index % 4 === 1 && value > 150)
            if (green >= 0) positions.add(green)
            if (sound && positions.size >= 3) return true
          }
          return false
        } finally { await audio.close() }
      })
    }, { timeout: 25000 }).toBe(true)
    expect(await bridge.evaluate(port => port.acknowledged)).toBeGreaterThan(2)
    await bridge.evaluate(port => port.end())
    await expect.poll(() => bridge.evaluate(port => port.stopped)).toBe(true)
    await expect(viewer.getByTestId('share-status')).toBeHidden()
    await expect(phone.getByTestId('share-screen')).toBeEnabled()
    await bridge.dispose()
  } finally { await phone.close() }
})
