// Installed windows need a way to retry after an offline launch. Do not cache
// invitations, room data or app bundles. Leave media and Socket.IO untouched.
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.mode !== 'navigate' || request.destination !== 'document' ||
      !request.url.startsWith(self.registration.scope)) return
  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Сеанс</title>
    <body style="margin:0;display:grid;place-items:center;min-height:100svh;background:#0b101b;color:white;font:16px system-ui">
    <main style="padding:24px;text-align:center"><h1>Нет подключения</h1>
    <p>Проверьте интернет и попробуйте войти снова.</p>
    <a style="color:#65f1d1" href="">Повторить</a></main></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )))
})
