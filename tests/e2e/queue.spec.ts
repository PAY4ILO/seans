import { test, expect, type Page } from '@playwright/test'
import express from 'express'
import { once } from 'node:events'
import { join } from 'node:path'

const position = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)

async function enter(page: Page, name: string, url = './') {
  await page.goto(url)
  await page.getByTestId('nickname').fill(name)
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText(name)
}

test('Очередь для двоих · права, голосование, готовность, автопереход и сохранение позиции', async ({ page: host, browser }) => {
  test.setTimeout(120000)
  const files = express()
  for (const name of ['sample.mp4', 'sample.webm']) {
    files.get('/' + name, (_, res) => res.sendFile(join(import.meta.dirname, name)))
  }
  const server = files.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const guest = await browser.newPage()
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Нет адреса тестового сервера')
    await enter(host, 'Оля')
    await enter(guest, 'Дима', host.url())
    await host.getByTestId('queue').click()
    const input = host.getByRole('textbox', { name: 'Добавить в очередь' })
    for (const name of ['sample.mp4', 'sample.webm']) {
      await input.fill('http://127.0.0.1:' + address.port + '/' + name)
      await host.getByRole('button', { name: 'Добавить в очередь' }).click()
      await expect(input).toHaveValue('')
    }
    const wait = host.getByLabel('Ждать готовности всех')
    await wait.click()
    await expect(wait).toBeChecked()
    await guest.getByTestId('queue').click()
    await expect(guest.getByTestId('queue-next')).toHaveCount(0)
    await expect(guest.getByTitle('Убрать из очереди')).toHaveCount(0)
    await expect(guest.locator('.queue-add')).toHaveCount(0)
    const vote = (name: string) => guest.locator('.queue-item').filter({ hasText: name }).getByTitle('Голосовать')
    await vote('sample.mp4').click()
    await expect(vote('sample.mp4')).toHaveAttribute('aria-pressed', 'true')
    await vote('sample.webm').click()
    await expect(vote('sample.mp4')).toHaveAttribute('aria-pressed', 'false')
    await expect(host.locator('.queue-item').first()).toContainText('sample.webm')
    await guest.keyboard.press('Escape')
    await host.getByTestId('queue-next').click()
    for (const page of [host, guest]) {
      await expect(page.locator('video')).toHaveJSProperty('duration', 75)
      await expect(page.getByTestId('confirm-ready')).toBeEnabled()
    }
    await expect(guest.getByTestId('seek')).toBeDisabled()
    await expect(guest.getByTestId('play-toggle')).toBeDisabled()
    await host.getByTestId('confirm-ready').click()
    await expect(guest.getByTestId('confirm-ready')).toContainText('1/2')
    await host.getByTestId('play-toggle').click()
    await expect(host.getByText('Дождитесь готовности всех участников.')).toBeVisible()
    await expect(guest.locator('video')).toHaveJSProperty('paused', true)
    await guest.getByTestId('confirm-ready').click()
    await expect(host.getByTestId('confirm-ready')).toContainText('2/2')
    await host.getByTestId('play-toggle').click()
    await expect.poll(() => position(guest)).toBeGreaterThan(0.25)
    await host.getByTestId('play-toggle').click()
    await expect(guest.locator('video')).toHaveJSProperty('paused', true)

    // With the readiness gate off, the clock should start the following film
    // as soon as the host loads its metadata.
    await host.getByTestId('queue').click()
    await wait.click()
    await expect(wait).not.toBeChecked()
    await host.keyboard.press('Escape')
    const seek = host.getByTestId('seek')
    const size = await seek.boundingBox()
    if (!size) throw Error('Нет шкалы просмотра')
    await seek.click({ position: { x: size.width * 0.96, y: size.height / 2 } })
    await expect.poll(() => position(guest)).toBeGreaterThan(70)
    await host.getByTestId('play-toggle').click()
    for (const page of [host, guest]) {
      await expect(page.locator('video')).toHaveJSProperty('duration', 90)
      await expect(page.locator('video')).toHaveJSProperty('paused', false)
      await expect(page.getByTestId('queue')).toContainText('0')
    }
    await host.getByTestId('play-toggle').click()
    await expect(guest.locator('video')).toHaveJSProperty('paused', true)
    await seek.click()
    await expect.poll(() => position(guest)).toBeCloseTo(45, 0)
    const invitation = host.url()
    await host.reload()
    await expect(host.getByTestId('permissions')).toBeVisible()
    await expect.poll(() => position(host)).toBeCloseTo(45, 0)
    await expect(host.locator('video')).toHaveJSProperty('paused', true)
    expect(host.url()).toBe(invitation)
  } finally {
    await guest.close()
    server.close()
  }
})
