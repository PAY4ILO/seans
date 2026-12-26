import { createWatchServer } from './server.ts'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 3000)
const { httpServer } = createWatchServer()

httpServer.listen(port, host, () => {
  console.log(`Сеанс запущен на http://${host}:${port}`)
})
