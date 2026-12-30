import { createServer } from 'node:http'
import { createWatchServer } from './server.ts'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 3000)

// Public installs from the previous release may still run "npm start".
// Do not create a second room network there. Old room state cannot migrate.
const legacy = !process.env.PUBLIC_ORIGIN && !['127.0.0.1','localhost','::1'].includes(host)
const httpServer = legacy ? createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({service:'redirect'}))
    return
  }
  res.writeHead(302, { Location:'https://pay4ilo.github.io/seans/', 'Referrer-Policy':'no-referrer' }).end()
}) : createWatchServer().httpServer

httpServer.listen(port, host, () => {
  console.log(legacy ? 'Открывайте Сеанс на GitHub Pages' : `Сеанс запущен на http://${host}:${port}`)
})
