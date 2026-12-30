import { test, expect, type Page } from '@playwright/test'

async function enter(page: Page, name: string, url = './') {
  await page.goto(url)
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name)
}

test('Громкость, подсветка речи, Push-to-Talk и отключение участника', async ({ page: host, browser }) => {
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true })
  try {
    await enter(host, 'Лена')
    await enter(guest, 'Иван', host.url())
    for (const page of [host, guest]) await page.getByTestId('voice-join').click()
    await expect(guest.getByTestId('voice-status')).toContainText('На связи')
    const mic = host.getByTestId('voice-toggle')
    await host.keyboard.press('Control+Shift+m')
    await expect(mic).toHaveAttribute('aria-pressed', 'true')
    await expect(guest.locator('.avatar.speaking')).toHaveCount(1)
    await host.getByTestId('voice-ptt').click()
    await expect(mic).toHaveAttribute('aria-pressed', 'false')
    await host.keyboard.down('v')
    await expect(mic).toHaveAttribute('aria-pressed', 'true')
    await host.keyboard.up('v')
    await expect(mic).toHaveAttribute('aria-pressed', 'false')
    await host.getByTestId('chat-input').press('v')
    await expect(mic).toHaveAttribute('aria-pressed', 'false')
    await guest.getByTestId('peer-volume').click()
    await guest.getByTestId('peer-level').press('ArrowRight')
    await expect(guest.getByTestId('peer-level')).toHaveValue('105')
    await guest.getByTestId('peer-mute').click()
    await expect(guest.getByTestId('peer-level')).toHaveValue('0')
    await guest.keyboard.press('Escape')
    await host.getByTestId('voice-relay').click()
    await expect(guest.getByTestId('voice-via-server')).toBeVisible()
    await guest.getByTestId('peer-volume').click()
    await expect(guest.getByTestId('peer-level')).toHaveValue('0')
    await guest.getByTestId('peer-mute').click()
    await expect(guest.getByTestId('peer-level')).toHaveValue('105')
    await guest.keyboard.press('Escape')
    await mic.hover()
    await host.mouse.down()
    await expect(guest.locator('.avatar.speaking')).toHaveCount(1)
    await host.mouse.up()
    await expect(mic).toHaveAttribute('aria-pressed', 'false')
    await host.evaluate(() => window.dispatchEvent(new Event('seans:voice-leave')))
    await expect(host.getByTestId('voice-join')).toBeVisible()
  } finally { await guest.close() }
})

test('GIF в чате и делегирование прав', async ({ page: host, browser }) => {
  const guest = await browser.newPage()
  try {
    await enter(host, 'Лена')
    await enter(guest, 'Иван', host.url())
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    await guest.getByTestId('chat-file').setInputFiles({ name: 'dot.gif', mimeType: 'image/gif', buffer: gif })
    await guest.getByTitle('Отправить', { exact: true }).click()
    await expect(host.getByAltText('Изображение от Иван')).toHaveAttribute('src', 'data:image/gif;base64,' + gif.toString('base64'))
    await host.getByTestId('permissions').click()
    for (const id of ['can-share', 'can-pause', 'can-seek', 'can-manage']) {
      await host.getByTestId(id).click()
      await expect(host.getByTestId(id)).toBeChecked()
    }
    await expect(guest.getByTestId('permissions')).toBeVisible()
    await host.getByTestId('kick').click()
    await host.getByTestId('confirm-kick').click()
    await expect(host.getByTestId('members')).not.toContainText('Иван')
  } finally { await guest.close() }
})
