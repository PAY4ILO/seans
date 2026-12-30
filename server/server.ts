import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { Server } from 'socket.io'
import type { ClientEvents, ServerEvents } from '../shared/protocol.ts'
import { createHost } from '../shared/host.ts'
import { RoomStore } from './rooms.ts'
import { configureHosting, allowedOrigins } from './hosting.ts'
import { readIceServers } from './voice.ts'
import { extensionZip } from './download.ts'

function delay(raw: string | undefined, fallback: number) {
  const ms = Number(raw)
  return Number.isInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : fallback
}

export function createWatchServer(options: { ttl?: number; grace?: number; iceServers?: RTCIceServer[]; database?: string } = {}) {
  const ttl = options.ttl ?? delay(process.env.ROOM_TTL_MS, 30 * 60_000)
  const grace = options.grace ?? delay(process.env.HOST_GRACE_MS, 15_000)
  const iceServers = options.iceServers ?? readIceServers(process.env.ICE_SERVERS)
  const store = new RoomStore(options.database)
  const app = express()
  app.disable('x-powered-by')
  app.get('/healthz', (_req, res) => res.json({ service: 'seans', version: 2 }))
  app.use((_req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer')
    res.set('X-Content-Type-Options', 'nosniff')
    next()
  })
  configureHosting(app)
  const zip = extensionZip()
  app.get('/seans-extension.zip', (_req,res)=>res.attachment('seans-extension.zip').send(zip))
  const dist = fileURLToPath(new URL('../dist/', import.meta.url))
  app.use(express.static(dist))
  app.get(/^[^.]*$/, (_req, res) => res.sendFile('index.html', { root: dist }))
  const httpServer = createServer(app)
  const pagesOrigin = process.env.PAGES_URL ? new URL(process.env.PAGES_URL).origin : undefined
  const publicSite = process.env.PUBLIC_ORIGIN
  const publicOrigin = publicSite ? new URL(publicSite).origin : undefined
  const io = new Server<ClientEvents, ServerEvents>(httpServer, {
    cors: { origin: [pagesOrigin, publicOrigin, ...allowedOrigins].filter((s): s is string => !!s) },
    maxHttpBufferSize: 768 * 1024,
    serveClient: false,
    allowRequest: (req, done) => {
      try {
        const { origin, host } = req.headers
        done(null, !origin || origin === pagesOrigin || origin === publicOrigin || allowedOrigins.includes(origin) || new URL(origin).host === host)
      } catch {
        done(null, false)
      }
    },
  })
  const host = createHost({ ttl, grace, iceServers, store, multiRoom: true })
  io.on('connection', socket => {
    host.connect({
      local: true,
      bufferedAmount: 0,
      get connected() { return socket.connected },
      onDrain: (notify: () => void) => { socket.conn.on('drain', notify) },
      on: socket.on.bind(socket),
      emit: socket.emit.bind(socket),
      disconnect: () => socket.disconnect(true),
    })
  })
  httpServer.once('close', host.close)
  return { httpServer, io }
}
