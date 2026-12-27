import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { Server, type Socket } from 'socket.io'
import type {
  Ack, ClientEvents, Member, Message, Player, Room, ServerEvents, Session, Watch,
} from '../shared/protocol.ts'
import { parseSource, updatePlayer, validDuration } from './media.ts'
import { readIceServers, readSignal } from './voice.ts'
import { extensionZip } from './download.ts'

type Peer = Socket<ClientEvents, ServerEvents>
type Seat = {
  member: Member
  socket?: Peer
  lastSeen: number
  sent: number[]
  watch?: { attempt: string; relay: boolean; started: boolean }
  relayBudget?: { at: number; available: number; queued: number }
  voicePeers?: Map<Seat, string> // Only relayed pairs, pinned to the other party's voiceId.
  voiceQueued?: number
  voiceSent?: number[]
  toggles?: number[]
}
type Timer = ReturnType<typeof setTimeout>
type State = {
  id: string
  hostId: string
  seats: Map<string, Seat> // Private reconnect token -> seat. Never serialize these keys.
  messages: Message[]
  player: Player
  expiry?: Timer
  handoff?: Timer
  finish?: Timer
}

function online(room: State) {
  return Array.from(room.seats.values()).filter(seat => seat.socket)
}

function snapshot(room: State): Room {
  const { id, hostId, player } = room
  return { id, hostId, player, members: online(room).map(seat => seat.member) }
}

function reject(ack: unknown, error: string) {
  if (typeof ack === 'function') ack({ ok: false, error })
}

function accept(ack: Ack) {
  ack({ ok: true, data: undefined })
}

function delay(raw: string | undefined, fallback: number) {
  const ms = Number(raw)
  return Number.isInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : fallback
}

// Per viewer: allow bursts of keyframes but bound both bandwidth and the
// pending Engine.IO queue. Dropping individual fragments would corrupt WebM.
const relayBurst = 1024 * 1024
function allowPart(seat: Seat, size: number) {
  const now = performance.now()
  const budget = seat.relayBudget ??= { at: now, available: relayBurst, queued: 0 }
  budget.available = Math.min(relayBurst, budget.available + (now - budget.at) * 256 * 1024 / 1000)
  budget.at = now
  const cost = Math.max(2048, size)
  if (budget.available < cost || budget.queued + cost > relayBurst) return false
  budget.available -= cost
  budget.queued += cost
  return true
}

function leaveVoice(seat: Seat) {
  for (const peer of seat.voicePeers?.keys() ?? []) peer.voicePeers?.delete(seat)
  seat.voicePeers = undefined
  seat.voiceQueued = 0
  seat.member.voiceId = null
  seat.member.muted = true
}

// Mono PCM16 at 16 kHz, one 40 ms frame per packet. Allow some batching
// over HTTP polling, but never let a single sender flood every listener.
const voiceFrameBytes = 16_000 * 2 * 40 / 1000
function allowVoiceFrame(seat: Seat) {
  const now = performance.now()
  const times = seat.voiceSent ??= []
  while (times.length && now - times[0] >= 1000) times.shift()
  if (times.length >= 40) return false
  times.push(now)
  return true
}

export function createWatchServer(options: { ttl?: number; grace?: number; iceServers?: RTCIceServer[] } = {}) {
  const ttl = options.ttl ?? delay(process.env.ROOM_TTL_MS, 30 * 60_000)
  const grace = options.grace ?? delay(process.env.HOST_GRACE_MS, 15_000)
  const iceServers = options.iceServers ?? readIceServers(process.env.ICE_SERVERS)
  const rooms = new Map<string, State>()
  const app = express()
  app.disable('x-powered-by')
  app.get('/healthz', (_req, res) => res.json({ service: 'seans', version: 1 }))
  app.use((_req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer')
    res.set('X-Content-Type-Options', 'nosniff')
    next()
  })
  const zip = extensionZip()
  app.get('/seans-extension.zip', (_req,res)=>res.attachment('seans-extension.zip').send(zip))
  const dist = fileURLToPath(new URL('../dist/', import.meta.url))
  app.use(express.static(dist))
  app.get(/^[^.]*$/, (_req, res) => res.sendFile('index.html', { root: dist }))
  const httpServer = createServer(app)
  const pagesOrigin = process.env.PAGES_URL ? new URL(process.env.PAGES_URL).origin : undefined
  const publicSite = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL
  const publicOrigin = publicSite ? new URL(publicSite).origin : undefined
  const io = new Server<ClientEvents, ServerEvents>(httpServer, {
    cors: { origin: [pagesOrigin, publicOrigin].filter((s): s is string => !!s) },
    maxHttpBufferSize: 96 * 1024,
    serveClient: false,
    allowRequest: (req, done) => {
      try {
        const { origin, host } = req.headers
        done(null, !origin || origin === pagesOrigin || origin === publicOrigin || new URL(origin).host === host)
      } catch {
        done(null, false)
      }
    },
  })
  const publish = (room: State) => io.to(room.id).emit('room', snapshot(room))

  function unsubscribe(room: State, seat: Seat) {
    const media = room.player.media
    if (seat.watch?.relay && media?.kind === 'screen') {
      const host = online(room).find(s => s.member.id === room.hostId)?.socket
      host?.emit('share:cancel', { from: seat.member.id, mediaId: media.id, attempt: seat.watch.attempt })
    }
    seat.watch = undefined
  }

  function endStream(room: State) {
    if (room.player.media?.kind !== 'screen') return
    room.player = { media: null, playing: false, position: 0, updatedAt: Date.now() }
    for (const seat of online(room)) {
      seat.watch = undefined
      seat.member.ready = false
    }
  }

  function scheduleEnd(room: State) {
    clearTimeout(room.finish)
    const player = room.player
    const duration = player.media?.duration
    if (!duration) return
    const elapsed = player.playing ? Math.max(0, Date.now() - player.updatedAt) : 0
    const remaining = (duration - player.position) * 1000 - elapsed
    if (remaining <= 0) {
      player.playing = false
      player.position = duration
      player.updatedAt = Date.now()
    } else if (player.playing) {
      room.finish = setTimeout(() => {
        scheduleEnd(room)
        if (!player.playing) publish(room)
      }, Math.ceil(remaining)).unref()
    }
  }

  function chooseHost(room: State, next = online(room)[0]) {
    endStream(room)
    for (const seat of room.seats.values()) seat.member.canPause = false
    clearTimeout(room.handoff)
    room.handoff = undefined
    room.hostId = next?.member.id ?? ''
    // The previous host may have left before their browser received metadata.
    const media = room.player.media
    if (media?.kind === 'url' && media.duration === null && next?.member.duration) {
      media.duration = next.member.duration
      scheduleEnd(room)
    }
  }

  io.on('connection', socket => {
    let current: { room: State; token: string; seat: Seat } | undefined
    socket.conn.on('drain', () => {
      if (current?.seat.socket !== socket) return
      if (current.seat.relayBudget) current.seat.relayBudget.queued = 0
      current.seat.voiceQueued = 0
    })

    function authorized(ack: unknown, hostOnly = false) {
      if (typeof ack !== 'function') return
      if (!current || current.seat.socket !== socket) {
        reject(ack, 'Сначала войдите в комнату.')
      } else if (hostOnly && current.seat.member.id !== current.room.hostId) {
        reject(ack, 'Управлять просмотром может только ведущий.')
      } else {
        return current
      }
    }

    function enter(
      input: { name: string; roomId?: string; token?: string },
      create: boolean,
      ack: Ack<Session>,
    ) {
      if (typeof ack !== 'function') return
      if (current) return reject(ack, 'Вы уже в комнате.')
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > 24 || /[\u0000-\u001f\u007f]/.test(name)) {
        return reject(ack, 'Введите ник от 1 до 24 символов.')
      }
      const now = Date.now()
      let room: State | undefined
      if (create) {
        room = {
          id: randomBytes(16).toString('base64url'), hostId: '',
          seats: new Map(), messages: [],
          player: { media: null, playing: false, position: 0, updatedAt: now },
        }
        rooms.set(room.id, room)
      } else {
        room = rooms.get(input.roomId ?? '')
        if (!room) return reject(ack, 'Комната не найдена или уже закрыта. Проверьте ссылку.')
        for (const [key, seat] of room.seats) {
          if (!seat.socket && now - seat.lastSeen >= ttl) room.seats.delete(key)
        }
      }
      clearTimeout(room.expiry)
      let token = input.token ?? ''
      let seat = room.seats.get(token)
      if (!seat) {
        token = randomBytes(32).toString('base64url')
        seat = {
          member: {
            id: randomUUID(), name, ready: false, duration: null, voiceId: null, muted: true, canPause: false,
          },
          lastSeen: now, sent: [],
        }
        room.seats.set(token, seat)
      }
      // Replace an old transport atomically, including a refresh before ping timeout.
      const old = seat.socket
      if (seat.member.id === room.hostId) endStream(room)
      unsubscribe(room, seat)
      leaveVoice(seat)
      if (seat.relayBudget) seat.relayBudget.queued = 0
      seat.socket = socket
      seat.member = { ...seat.member, ready: false, duration: null }
      current = { room, token, seat }
      old?.emit('replaced')
      old?.disconnect(true)
      socket.join(room.id)
      if (room.hostId === seat.member.id) {
        clearTimeout(room.handoff)
        room.handoff = undefined
      } else if (!room.handoff && !online(room).some(s => s.member.id === room.hostId)) {
        chooseHost(room)
      }
      ack({ ok: true, data: {
        room: snapshot(room), token, selfId: seat.member.id,
        messages: room.messages, iceServers, now: Date.now(),
      } })
      publish(room)
    }

    function leave(explicit: boolean) {
      if (!current || current.seat.socket !== socket) return
      const { room, token, seat } = current
      current = undefined
      socket.leave(room.id)
      unsubscribe(room, seat)
      leaveVoice(seat)
      seat.socket = undefined
      seat.lastSeen = Date.now()
      if (explicit) room.seats.delete(token)
      if (seat.member.id === room.hostId) {
        endStream(room)
        if (explicit) chooseHost(room)
        else {
          room.handoff = setTimeout(() => {
            chooseHost(room)
            publish(room)
          }, grace).unref()
        }
      }
      if (online(room).length === 0) {
        room.expiry = setTimeout(() => {
          clearTimeout(room.handoff)
          clearTimeout(room.finish)
          rooms.delete(room.id)
        }, ttl).unref()
      }
      publish(room)
    }

    socket.on('create', (input, ack) => enter(input, true, ack))
    socket.on('join', (input, ack) => enter(input, false, ack))
    socket.on('disconnect', () => leave(false))
    socket.on('leave', ack => {
      if (!authorized(ack)) return
      leave(true)
      accept(ack)
    })
    socket.on('clock', ack => { if (typeof ack === 'function') ack(Date.now()) })

    socket.on('source', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const { room } = ctx
      const media = parseSource(input)
      if (typeof media === 'string') return reject(ack, media)
      clearTimeout(room.finish)
      room.player = { media, playing: false, position: 0, updatedAt: Date.now() }
      for (const seat of online(room)) {
        seat.watch = undefined
        seat.member.ready = media.kind === 'screen' && seat.member.id === room.hostId
        seat.member.duration = null
      }
      ack({ ok: true, data: media })
      publish(room)
    })

    socket.on('permission', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const target = online(ctx.room).find(s => s.member.id === input?.memberId)
      if (!target || target === ctx.seat || typeof input.canPause !== 'boolean') {
        return reject(ack, 'Участник недоступен.')
      }
      target.member.canPause = input.canPause
      publish(ctx.room)
      accept(ack)
    })

    socket.on('control', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat } = ctx
      const toggle = input?.action === 'play' || input?.action === 'pause'
      if (seat.member.id !== room.hostId && !(seat.member.canPause && toggle)) {
        return reject(ack, 'Для этого действия нужно разрешение ведущего.')
      }
      const media = room.player.media
      if (media?.kind === 'screen') {
        if (!toggle || !media.remote || media.id !== input.mediaId) return reject(ack, 'Плеер вкладки недоступен.')
        const host = online(room).find(s => s.member.id === room.hostId)?.socket
        if (!host) return reject(ack, 'Ведущий отключился.')
        seat.toggles = (seat.toggles || []).filter(t=>Date.now()-t<1500)
        if (seat.toggles.length >= 5) return reject(ack, 'Подождите немного.')
        seat.toggles.push(Date.now())
        // Confirm the source player's actual response. Never pause the WebRTC receiver.
        host.timeout(4200).emit('share:command', { mediaId: media.id, action: input.action }, (err, reply) => {
          if (room.player.media !== media || !media.remote || err || !reply) return reject(ack, 'Нет связи с плеером вкладки.')
          if (!reply.ok) return reject(ack, typeof reply.error === 'string' ? reply.error.slice(0, 180) : 'Не удалось управлять вкладкой.')
          if (typeof reply.data?.playing !== 'boolean') return reject(ack, 'Плеер не ответил.')
          room.player.playing = reply.data.playing
          room.player.updatedAt = Date.now()
          publish(room)
          accept(ack)
        })
        return
      }
      const error = updatePlayer(room.player, input)
      if (error) return reject(ack, error)
      scheduleEnd(room)
      publish(room)
      accept(ack)
    })

    socket.on('ready', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat: { member } } = ctx
      const media = room.player.media
      if (!media || media.kind === 'screen' || input?.mediaId !== media.id) return reject(ack, 'Видео уже изменилось.')
      const { duration } = input
      if (duration !== null && !validDuration(duration)) {
        return reject(ack, 'Не удалось определить длительность видео.')
      }
      member.ready = duration !== null
      member.duration = duration
      if (member.id === room.hostId && media.kind === 'url' && duration !== null) {
        media.duration = duration
        scheduleEnd(room)
      }
      publish(room)
      accept(ack)
    })

    socket.on('transfer', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const { room } = ctx
      const next = online(room).find(s => s.member.id === input?.memberId)
      if (!next || next === ctx.seat) return reject(ack, 'Выберите другого участника в комнате.')
      chooseHost(room, next)
      publish(room)
      accept(ack)
    })

    socket.on('chat', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat } = ctx
      const now = Date.now()
      const text = typeof input?.text === 'string' ? input.text.trim() : ''
      if (!text || text.length > 1000) return reject(ack, 'Введите сообщение от 1 до 1000 символов.')
      seat.sent = seat.sent.filter(t => now - t < 5000)
      if (seat.sent.length >= 5) return reject(ack, 'Слишком много сообщений. Подождите несколько секунд.')
      seat.sent.push(now)
      const message: Message = {
        id: randomUUID(), senderId: seat.member.id, name: seat.member.name, text, at: now,
      }
      room.messages.push(message)
      if (room.messages.length > 100) room.messages.shift()
      io.to(room.id).emit('message', message)
      accept(ack)
    })

    socket.on('share:state', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const { room } = ctx
      const media = room.player.media
      if (media?.kind !== 'screen' || input?.mediaId !== media.id ||
          typeof input.enabled !== 'boolean' || typeof input.playing !== 'boolean') return reject(ack, 'Показ завершён.')
      media.remote = input.enabled
      room.player.playing = input.enabled && input.playing
      room.player.updatedAt = Date.now()
      publish(room)
      accept(ack)
    })

    socket.on('share:stop', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const media = ctx.room.player.media
      if (media?.kind !== 'screen' || input?.mediaId !== media.id) return reject(ack, 'Показ завершён.')
      endStream(ctx.room)
      publish(ctx.room)
      accept(ack)
    })
    socket.on('share:ready', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const media = ctx.room.player.media
      if (media?.kind !== 'screen' || input?.mediaId !== media.id || typeof input.ready !== 'boolean') {
        return reject(ack, 'Показ завершён.')
      }
      if (ctx.seat.member.ready !== input.ready) {
        ctx.seat.member.ready = input.ready
        publish(ctx.room)
      }
      accept(ack)
    })
    function subscribe(event: 'share:watch' | 'share:relay', input: Watch, ack: Ack) {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat } = ctx
      const media = room.player.media
      const host = online(room).find(s => s.member.id === room.hostId)?.socket
      if (media?.kind !== 'screen' || input?.mediaId !== media.id || !host || host === socket ||
          typeof input.attempt !== 'string' || !/^[\w-]{1,64}$/.test(input.attempt)) return reject(ack, 'Показ недоступен.')
      const relay = event === 'share:relay'
      if (relay && online(room).filter(s => s !== seat && s.watch?.relay).length >= 6) {
        return reject(ack, 'Через сервер уже смотрят 6 зрителей.')
      }
      seat.watch = { attempt: input.attempt, relay, started: false }
      host.emit(event, { from: seat.member.id, mediaId: media.id, attempt: input.attempt })
      accept(ack)
    }
    socket.on('share:watch', (input, ack) => subscribe('share:watch', input, ack))
    socket.on('share:relay', (input, ack) => subscribe('share:relay', input, ack))
    socket.on('share:cancel', input => {
      if (!current || current.seat.socket !== socket) return
      const { room, seat } = current
      const media = room.player.media
      if (media?.kind === 'screen' && media.id === input?.mediaId &&
          seat.watch?.relay && seat.watch.attempt === input.attempt) unsubscribe(room, seat)
    })
    socket.on('share:part', input => {
      if (!current || current.seat.socket !== socket || current.seat.member.id !== current.room.hostId) return
      const { room } = current
      const media = room.player.media
      if (media?.kind !== 'screen' || input?.mediaId !== media.id) return
      const target = online(room).find(s => s.member.id === input.to)
      if (!target?.socket || !target.watch?.relay || target.watch.attempt !== input.attempt) return
      const { mediaId, attempt, data, mime, error } = input
      // Socket.IO decodes the browser's ArrayBuffer as a Buffer in Node.
      if (!Buffer.isBuffer(input.data) || data.byteLength > 48 * 1024) return
      if (error !== undefined && typeof error !== 'boolean') return
      if (error) {
        if (data.byteLength || mime !== undefined) return
      } else {
        if (!data.byteLength) return
        if (target.watch.started ? mime !== undefined :
          mime !== 'video/webm;codecs=vp8,opus' && mime !== 'video/webm;codecs=vp8') return
      }
      if (error || !allowPart(target, data.byteLength)) {
        unsubscribe(room, target)
        target.socket.emit('share:part', { mediaId, attempt, error: true, data: new ArrayBuffer(0) })
        return
      }
      target.watch.started = true
      target.socket.emit('share:part', { mediaId, attempt, data, mime })
    })
    socket.on('share:signal', input => {
      if (!current || current.seat.socket !== socket) return
      const { room, seat } = current
      const media = room.player.media
      if (media?.kind !== 'screen' || input?.mediaId !== media.id || !input.attempt) return
      const target = online(room).find(s => s.member.id === input.to)
      if (!target || target === seat) return
      const sending = seat.member.id === room.hostId
      const watch = (sending ? target : seat).watch
      if ((!sending && target.member.id !== room.hostId) || watch?.relay || watch?.attempt !== input.attempt) return
      const data = readSignal(input.data)
      if (!data || ('description' in data && data.description.type !== (sending ? 'offer' : 'answer'))) return
      target.socket?.emit('share:signal', { from: seat.member.id, mediaId: media.id, attempt: input.attempt, data })
    })

    socket.on('voice:join', ack => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat: { member } } = ctx
      if (!member.voiceId && online(room).filter(s => s.member.voiceId).length >= 6) {
        return reject(ack, 'В голосовом чате уже 6 участников.')
      }
      member.voiceId ??= randomUUID()
      publish(room)
      ack({ ok: true, data: { voiceId: member.voiceId } })
    })
    socket.on('voice:leave', ack => {
      const ctx = authorized(ack)
      if (!ctx) return
      leaveVoice(ctx.seat)
      publish(ctx.room)
      accept(ack)
    })
    socket.on('voice:mute', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      if (!ctx.seat.member.voiceId || typeof input?.muted !== 'boolean') {
        return reject(ack, 'Сначала войдите в голосовой чат.')
      }
      ctx.seat.member.muted = input.muted
      publish(ctx.room)
      accept(ack)
    })
    socket.on('voice:signal', input => {
      if (!current || current.seat.socket !== socket) return
      const { id, voiceId } = current.seat.member
      if (!voiceId || !input?.voiceId || input.to === id) return
      const target = online(current.room).find(s =>
        s.member.id === input.to && s.member.voiceId === input.voiceId)
      if (target && current.seat.voicePeers?.has(target)) return
      const data = target && readSignal(input.data)
      if (target && data) target.socket?.emit('voice:signal', { from: id, voiceId, data })
    })
    socket.on('voice:relay', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const seat = ctx.seat
      const { id, voiceId } = seat.member
      const peer = online(ctx.room).find(s => s.member.id === input?.to)
      if (!voiceId || !peer?.socket || peer === seat || !peer.member.voiceId ||
          peer.member.voiceId !== input.voiceId) return reject(ack, 'Собеседник недоступен.')
      // Both sides may detect the ICE failure at once. Set up exactly one pair.
      if (!seat.voicePeers?.has(peer)) {
        seat.voicePeers ??= new Map()
        peer.voicePeers ??= new Map()
        seat.voicePeers.set(peer, peer.member.voiceId)
        peer.voicePeers.set(seat, voiceId)
        socket.emit('voice:relay', { from: peer.member.id, voiceId: peer.member.voiceId })
        peer.socket.emit('voice:relay', { from: id, voiceId })
      }
      accept(ack)
    })
    socket.on('voice:audio', input => {
      if (!current || current.seat.socket !== socket) return
      const seat = current.seat
      const { id, voiceId, muted } = seat.member
      if (!voiceId || muted || voiceId !== input?.voiceId || !seat.voicePeers?.size ||
          input.data?.byteLength !== voiceFrameBytes || !Buffer.isBuffer(input.data) || !allowVoiceFrame(seat)) return
      for (const [peer, peerVoiceId] of seat.voicePeers) {
        if (!peer.socket || peer.member.voiceId !== peerVoiceId || peer.voicePeers?.get(seat) !== voiceId) continue
        // Avoid volatile emits: polling is writable only while a GET is pending.
        // Bound each recipient's queue to about 400 ms even with five talkers.
        const queued = peer.voiceQueued ?? 0
        if (queued >= 10 * peer.voicePeers.size) continue
        peer.voiceQueued = queued + 1
        peer.socket.emit('voice:audio', { from: id, voiceId, data: input.data })
      }
    })
  })

  return { httpServer, io }
}
