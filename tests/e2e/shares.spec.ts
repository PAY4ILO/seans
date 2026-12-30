import { test, expect, type Page } from '@playwright/test'

// Only the system picker is synthetic. Both simultaneous directions go through
// the real WebRTC stack and the decoded frame colours identify each source.
async function setup(page: Page, name: string, color: string, url = '/') {
  await page.addInitScript(color => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      value: (opts: DisplayMediaStreamOptions) => {
        const canvas = document.createElement('canvas')
        canvas.width = 320
        canvas.height = 180
        const ctx = canvas.getContext('2d')!
        const stream = canvas.captureStream(15)
        const track = stream.getVideoTracks()[0]
        const settings = track.getSettings.bind(track)
        track.getSettings = () => ({...settings(), displaySurface: 'browser'})
        Object.assign(window, { picker: opts.video, sharing: track })
        let x = 0
        const timer = window.setInterval(() => {
          if (track.readyState === 'ended') return clearInterval(timer)
          ctx.fillStyle = color
          ctx.fillRect(0, 0, 320, 180)
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(x++ % 310, 30, 10, 40)
        }, 65)
        return Promise.resolve(stream)
      },
    })
  },color)
  await page.goto(url)
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name, { timeout:50000 })
}

async function picture(page: Page, color: 'red' | 'blue') {
  await expect.poll(async () => {
    const play = page.getByTestId('start-viewing')
    if (await play.isVisible()) await play.click()
    return page.evaluate(() => {
      const v = document.querySelector('video')
      if (!v || v.readyState < 2) return
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.drawImage(v, 0, 0)
      const [red, , blue] = ctx.getImageData(50, 100, 1, 1).data
      return red > 200 ? 'red' : blue > 200 ? 'blue' : ''
    })
  }, { timeout: 15000 }).toBe(color)
}

test('Два независимых показа, переключение, настройки, метрики и остановка по горячей клавише', async ({page: host, browser}) => {
  test.setTimeout(120000)
  const guest = await browser.newPage()
  try {
    await setup(host, 'Ира', '#ff0000')
    await setup(guest, 'Лёша', '#0000ff', host.url())
    await expect(guest.getByTestId('share-tab')).toBeHidden()
    await host.getByTestId('share-quality').selectOption('1080')
    await host.getByTestId('share-fps').selectOption('60')
    await host.getByTestId('share-tab').click()
    await picture(guest, 'red')
    expect(await host.evaluate(() => (window as Window & {picker?: unknown}).picker)).toMatchObject({
      height: { max:1080 }, frameRate: { max:60 },
    })
    await expect(guest.getByTestId('share-stats')).toContainText('WebRTC')
    await expect(guest.getByTestId('share-stats')).toContainText('FPS')
    await host.getByTestId('permissions').click()
    await host.getByTestId('can-share').click()
    await expect(host.getByTestId('can-share')).toBeChecked()
    await expect(guest.getByTestId('share-tab')).toBeVisible()
    await host.getByRole('dialog').getByLabel('Закрыть', { exact:true }).click()
    await guest.getByTestId('share-tab').click()
    await expect(host.getByTestId('select-share')).toHaveCount(2)
    await host.getByTestId('select-share').filter({hasText:'Лёша'}).click()
    await guest.getByTestId('select-share').filter({hasText:'Ира'}).click()
    await picture(host, 'blue')
    await picture(guest, 'red')
    await host.getByTestId('share-quality').selectOption('480')
    await host.getByTestId('share-auto').uncheck()
    await expect(host.locator('video')).toHaveJSProperty('muted', false)
    await guest.getByTestId('select-share').filter({hasText:'Мой экран'}).click()
    await picture(guest, 'blue')
    await expect(guest.locator('video')).toHaveJSProperty('muted', true)
    await guest.keyboard.press('Control+Shift+s')
    await expect(guest.getByTestId('share-stop')).toBeHidden()
    await picture(guest, 'red')
    await expect(host.getByTestId('select-share')).toHaveCount(0)
    await expect(host.getByTestId('share-stop')).toBeVisible()
    await host.evaluate(() => window.dispatchEvent(new Event('seans:share')))
    await expect(guest.getByTestId('share-status')).toBeHidden()
    for (const page of [host,guest]) {
      expect(await page.evaluate(() => (window as Window & {sharing?: MediaStreamTrack}).sharing?.readyState)).toBe('ended')
    }
  } finally { await guest.close() }
})
