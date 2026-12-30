import { chromium, expect } from '@playwright/test'
import { test } from 'node:test'
import { once } from 'node:events'
import express from 'express'
import { join } from 'node:path'

test('GitHub Pages · прямой вход, пароль, очередь, чат, реакции, микрофоны и повторное открытие', {timeout:160000}, async t => {
  let url=process.env.PAGES_URL
  if (!url) {
    const app=express()
    app.use('/seans',express.static('dist'))
    const server=app.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>server.close())
    url='http://127.0.0.1:'+server.address().port+'/seans/'
  }
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined,
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
  t.after(()=>browser.close())
  const host=await browser.newPage({viewport:{width:1440,height:900}})
  const guest=await browser.newPage({viewport:{width:390,height:844}})
  const errors=[]
  for (const page of [host,guest]) {
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
    page.on('request',r=>{if(r.url().includes('/socket.io/')) errors.push(r.url())})
    page.on('websocket',ws=>{if(ws.url().includes('/socket.io/')) errors.push(ws.url())})
    if(process.env.DEBUG_ROOM) page.on('console',m=>console.log(m.type(),m.text().slice(0,140)))
  }
  const shot=async (page,file)=>{if (process.env.DEBUG_ROOM) await page.screenshot({path:join('..',file+'.png'),fullPage:true})}
  await host.goto(url)
  await host.getByTestId('nickname').fill('Маша')
  await shot(host,'home')
  await host.locator('.room-options').click()
  await host.getByLabel('Название').fill('Субботнее кино')
  await host.getByLabel('Пароль').fill('evening')
  await host.getByLabel('Постоянная комната').check()
  await host.getByText('Готово',{exact:true}).click()
  await host.getByTestId('enter').click()
  await expect(host.getByTestId('members')).toContainText('Маша')
  const invitation=host.url()
  expect(invitation).toMatch(/\/seans\/\?room=[\w-]{22}$/)
  await shot(host,'host')
  await guest.goto(invitation)
  await guest.getByTestId('nickname').fill('Федя')
  await guest.getByLabel('Пароль комнаты').fill('wrong')
  await guest.getByTestId('enter').click()
  await expect(guest.getByRole('alert')).toContainText('Неверный пароль',{timeout:50000})
  await guest.getByLabel('Пароль комнаты').fill('evening')
  await guest.getByTestId('enter').click()
  await expect(host.getByTestId('members')).toContainText('Федя',{timeout:10000})
  await guest.getByTestId('chat-input').fill('Начинаем?')
  await guest.getByTestId('chat-input').press('Enter')
  await expect(host.getByRole('log')).toContainText('Начинаем?')
  await host.locator('.programme .reactions button').first().click()
  await expect(guest.locator('.reaction-layer span')).toHaveCount(1)
  await host.getByTestId('queue').click()
  await host.getByRole('textbox',{name:'Добавить в очередь'}).fill('https://example.org/episode-2.mp4')
  await host.locator('.queue-add button').click()
  await guest.getByTestId('queue').click()
  await guest.getByTitle('Голосовать').click()
  await expect(host.getByTitle('Голосовать')).toContainText('1')
  for(const page of [host,guest]) await page.getByLabel('Закрыть',{exact:true}).click()
  await shot(guest,'guest')
  expect(await guest.evaluate(()=>document.body.scrollWidth)).toBeLessThanOrEqual(390)
  for (const page of [host,guest]) await page.getByTestId('voice-join').click()
  for (const page of [host,guest]) await expect(page.getByTestId('voice-leave')).toBeVisible()
  await host.reload()
  await expect(host.getByTestId('members')).toContainText('Маша')
  await expect(host.getByTestId('queue')).toContainText('1')
  expect(host.url()).toBe(invitation)
  await host.getByRole('button',{name:'Выйти из комнаты'}).click()
  await host.locator('dialog .danger').click()
  await host.getByText(/Мои комнаты/).click()
  await host.getByText('Субботнее кино').click()
  await host.getByTestId('enter').click()
  await expect(host.getByTestId('queue')).toContainText('1')
  expect(host.url()).toBe(invitation)
  expect(errors).toEqual([])
})
