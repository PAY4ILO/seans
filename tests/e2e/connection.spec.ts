import { expect, test, type Page } from '@playwright/test'

async function createOnce(page: Page) {
  await page.goto('./')
  await page.getByTestId('nickname').fill('Лена')
  await page.getByTestId('enter').click()
  await expect(page.getByTestId('members')).toContainText('Лена', { timeout: 20_000 })
  await expect(page.getByTestId('invite')).toBeVisible()
  await expect(page).toHaveURL(/(?:\/room\/|\?room=)[\w-]{22}$/)
}

test('Одно нажатие создаёт комнату даже при потере первого подтверждения', async ({ page }) => {
  let dropped = false
  await page.routeWebSocket(/\/socket\.io\//, client => {
    const server = client.connectToServer()
    if (dropped) return
    // Let the server receive the real create event, but lose its Socket.IO
    // acknowledgement before the browser can save the room or reconnect token.
    let ack = ''
    client.onMessage(frame => {
      const event = /^42(\d+)\["create",/.exec(String(frame))
      if (event) ack = '43' + event[1] + '['
      server.send(frame)
    })
    server.onMessage(async frame => {
      if (dropped) return
      if (ack && String(frame).startsWith(ack)) {
        dropped = true
        await Promise.all([client.close(), server.close()])
      } else {
        client.send(frame)
      }
    })
  })
  await createOnce(page)
  expect(dropped).toBe(true)
})

test('При блокировке WebSocket комната создаётся через HTTP polling', async ({ page }) => {
  // Only block ws: and wss: on this page. The browser emits a real handshake
  // error and the Socket.IO client must switch to an HTTP transport.
  await page.route('**/', async route => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'Content-Security-Policy': 'connect-src http: https:' },
    })
  }, { times: 1 })
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      if (/^wss?:/.test(event.blockedURI)) document.documentElement.dataset.wsBlocked = 'true'
    })
  })
  let createdByPolling = false
  page.on('request', request => {
    if (new URL(request.url()).searchParams.get('transport') === 'polling' &&
        request.postData()?.includes('["create",')) createdByPolling = true
  })
  await createOnce(page)
  await expect(page.locator('html')).toHaveAttribute('data-ws-blocked', 'true')
  expect(createdByPolling).toBe(true)
})
