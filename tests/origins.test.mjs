// Run against GitHub Pages with an isolated emulator of the bundled client.
import { chromium, expect } from '@playwright/test'
import { test } from 'node:test'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

const pages = process.env.PAGES_URL || 'https://pay4ilo.github.io/seans/'
const app = 'https://seans.invalid'
test('Одна комната на двух доменах', { timeout: 170000 }, async t => {
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  t.after(() => browser.close())
  const host = await browser.newPage()
  const guest = await browser.newPage()
  const pageErrors = []
  for (const page of [host,guest]) {
    page.on('pageerror', e => pageErrors.push(e.message))
    page.on('request', req => {
      if (req.url().includes('/socket.io/')) pageErrors.push('Unexpected server connection')
    })
  }
  async function enter(page, url, nickname) {
    await page.goto(url, {timeout: 90000})
    await page.getByTestId('nickname').fill(nickname)
    await page.getByTestId('enter').click()
    await expect(page.getByTestId('members')).toContainText(nickname, {timeout: 80000})
  }
  await enter(host, pages, 'Кино')
  const id = new URL(host.url()).searchParams.get('room')
  expect(id).toMatch(/^[\w-]{22}$/)
  await host.context().grantPermissions(['clipboard-write','clipboard-read'])
  await host.getByTestId('invite').click()
  await expect.poll(()=>host.evaluate(()=>navigator.clipboard.readText())).toBe(host.url())
  await guest.route(app+'/**',route=>{
    const path = new URL(route.request().url()).pathname
    const asset = join('dist-app', path==='/'?'index.html':path)
    return existsSync(asset) ? route.fulfill({path:asset}) : route.abort()
  })
  await enter(guest,app+'/?room='+id,'Вега')
  await expect(host.getByTestId('members')).toContainText('Вега')
  await guest.getByTestId('chat-input').fill('Можно начинать')
  await guest.getByTestId('chat-input').press('Enter')
  await expect(host.getByRole('log')).toContainText('Можно начинать')
  await host.getByTestId('add-video').click()
  await host.getByTestId('local-tab').click()
  const file=join(import.meta.dirname,'e2e','sample.webm')
  for(const page of [host,guest]) await page.getByTestId('local-file').setInputFiles(file)
  await expect(guest.getByTestId('play-toggle')).toBeDisabled()
  await host.getByTestId('play-toggle').click()
  await expect.poll(()=>guest.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(0.5)
  await host.getByTestId('seek').click()
  await expect.poll(()=>guest.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(36)
  await host.getByTestId('permissions').click()
  await host.getByTestId('can-pause').click()
  await expect(guest.getByTestId('play-toggle')).toBeEnabled()
  await guest.getByTestId('play-toggle').click()
  await expect(host.locator('video')).toHaveJSProperty('paused',true)
  await expect(guest.getByTestId('seek')).toBeDisabled()
  await host.getByTestId('can-pause').click()
  await expect(guest.getByTestId('play-toggle')).toBeDisabled()
  await host.locator('dialog[open] [aria-label="Закрыть"]').click()
  const late=await browser.newPage({viewport:{width:390,height:844},isMobile:true})
  await enter(late,host.url(),'Маяк')
  await expect(guest.getByTestId('members')).toContainText('Маяк')
  await late.getByTestId('local-file').setInputFiles(file)
  await expect.poll(()=>late.locator('video').evaluate(v=>v.currentTime)).toBeGreaterThan(36)
  for(const page of [host,guest])await page.getByTestId('voice-join').click()
  for(const page of [host,guest])await expect(page.getByTestId('voice-status')).toContainText('На связи',{timeout:20000})
  await guest.getByRole('button',{name:'Выйти из комнаты'}).click()
  await guest.locator('dialog .danger').click()
  await expect(host.getByTestId('members')).not.toContainText('Вега')
  await host.getByRole('button',{name:'Выйти из комнаты'}).click()
  await host.locator('dialog .danger').click()
  await expect(host).toHaveURL(pages)
  expect(pageErrors).toEqual([])
})
