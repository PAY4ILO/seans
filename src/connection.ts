import { appendMessage } from '../shared/protocol'
import { bookmark, ownerKey, readProfile } from './library'
import { useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import type { Connection, Create, Result, Session } from '../shared/protocol'
import { directClient, directSocket } from './direct'
import { direct, home, server, invitation as invite, roomPath } from './routes'

// Keep the initial handshake and room request on the same connection. Some
// proxies lose the polling session while upgrading it to a WebSocket.
export const socket: Connection = direct ? directSocket : io(server, {
  autoConnect: false, transports: ['websocket', 'polling'],
  tryAllTransports: true, upgrade: false, timeout: 15000,
})
const unavailable = direct ? 'Нет связи с создателем комнаты. Убедитесь, что у него открыта комната и сеть разрешает WebRTC.' : 'Нет связи с сервером. Попробуйте ещё раз.'
export async function request<T>(promise: Promise<Result<T>>): Promise<T> {
  try {
    const reply = await promise.catch(() => { throw new Error(unavailable) })
    if (!reply.ok) throw new Error(reply.error)
    return reply.data
  } catch (error) {
    throw error instanceof Error ? error : new Error(unavailable)
  }
}

type Ticket = { roomId: string; name: string; token: string }
function readTicket(): Ticket | null {
  try {
    const ticket = JSON.parse(sessionStorage.getItem('seans:' + invite) || 'null')
    if (invite && ticket?.roomId === invite && ticket?.name && ticket?.token) return ticket
  } catch { /* Session storage can be disabled. */ }
  return null
}
function remember(ticket: Ticket, remove = false) {
  try {
    const key = 'seans:' + ticket.roomId
    if (remove) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify(ticket))
  } catch { /* In-memory reconnect still works. */ }
}

// Midpoint of a low-latency request approximates server time. Keep the estimate
// in performance.now's monotonic frame so adjusting the PC clock won't seek.
let offset = Date.now() - performance.now()
let samples: { offset: number; delay: number }[] = []
export const serverNow = () => performance.now() + offset
function sample(sent: number, now: number) {
  const received = performance.now()
  samples.push({ offset: now - (sent + received) / 2, delay: received - sent })
  samples = samples.slice(-6)
  offset = samples.reduce((best, s) => s.delay < best.delay ? s : best).offset
}

function waitForConnection(deadline: number) {
  return new Promise<void>((resolve, reject) => {
    function connected() {
      clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(() => {
      if (direct) socket.disconnect()
      socket.off('connect', connected)
      reject(new Error(unavailable))
    }, Math.max(0, deadline - performance.now()))
    socket.once('connect', connected)
    if (!socket.active) socket.connect()
  })
}

// Retry only admission after a broken transport. A refusal from the server
// is final, and player commands and chat messages are never replayed here.
async function admit(input: Create, roomId?: string, token?: string) {
  const key = direct && directClient.local ? ownerKey(roomId) : undefined
  if (direct && (!window.RTCPeerConnection || !window.isSecureContext)) throw Error('Для комнаты нужны HTTPS и поддержка WebRTC. Обновите браузер или приложение.')
  if (key && roomId) await directClient.claim(roomId)
  const deadline = performance.now() + (direct ? 45000 : 90000)
  for (let attempt = 0; attempt < 4 && performance.now() < deadline; attempt++) {
    if (!socket.connected) await waitForConnection(deadline)
    const sent = performance.now()
    const id = socket.id
    try {
      const reply = await (roomId && key
        ? socket.timeout(10000).emitWithAck('reopen', {roomId,name:input.name,avatar:input.avatar,recoveryKey:key})
        : roomId
        ? socket.timeout(10000).emitWithAck('join', { ...input, roomId, token })
        : socket.timeout(10000).emitWithAck('create', input))
      return { reply, sent }
    } catch {
      if (!socket.active) return null // explicitly left or replaced in another tab
      // Lost acknowledgement on a still-open socket. Start a fresh session
      // before retrying so a previous request cannot leave this socket seated.
      if (socket.connected && socket.id === id) socket.disconnect().connect()
    }
  }
  throw new Error(unavailable)
}

export function useSession() {
  const ticket = useRef<Ticket | null>(readTicket())
  const [session, setSession] = useState<Session | null>(null)
  const [connected, setConnected] = useState(false)
  const [pending, setPending] = useState(Boolean(ticket.current))
  const [error, setError] = useState('')
  const [linkId, setLinkId] = useState(invite)
  const joining = useRef(false)

  async function enter(input: Create, roomId?: string, token?: string) {
    if (joining.current) return
    joining.current = true
    setError('')
    setPending(true)
    try {
      const result = await admit(input, roomId, token)
      if (!result) return
      const { reply, sent } = result
      if (!reply.ok) {
        if (ticket.current) remember(ticket.current, true)
        ticket.current = null
        setSession(null)
        setError(reply.error)
        return
      }
      const data = reply.data
      if (direct && directClient.local) {
        await directClient.claim(data.room.id)
        directClient.publish(data)
      }
      bookmark(data)
      samples = []
      sample(sent, data.now)
      // Admission includes storage and password verification. Re-sample
      // immediately so it cannot skew playback for the first 12 seconds.
      const connection = socket.id
      for (const delay of [0, 400, 1200]) window.setTimeout(() => {
        if (!socket.connected || connection !== socket.id) return
        const start = performance.now()
        socket.timeout(4000).emit('clock', (err, now) => {
          if (!err && connection === socket.id && Number.isFinite(now)) sample(start, now)
        })
      }, delay)
      ticket.current = { name: input.name, roomId: data.room.id, token: data.token }
      remember(ticket.current)
      const path = roomPath(data.room.id)
      if (location.pathname + location.search !== path) history.pushState(null, '', path)
      setLinkId(data.room.id)
      setSession(data)
      setConnected(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      joining.current = false
      setPending(false)
    }
  }

  useEffect(() => {
    function connect() {
      const t = ticket.current
      if (t) void enter({name:t.name,avatar:readProfile().avatar}, t.roomId, t.token)
    }
    function disconnect() { setConnected(false) }
    function replaced() {
      if (ticket.current) remember(ticket.current, true)
      ticket.current = null
      setConnected(false)
      setSession(null)
      setError('Сеанс открыт в другой вкладке. Вы можете войти под новым ником.')
    }
    function kicked() {
      replaced()
      setError('Вас исключили из комнаты.')
    }
    function syncClock() {
      if (!socket.connected || !ticket.current) return
      const sent = performance.now()
      socket.timeout(4000).emit('clock', (err, time) => {
        if (!err && typeof time === 'number') sample(sent, time)
      })
    }
    function reload() { location.reload() }
    socket.on('connect', connect).on('disconnect', disconnect).on('replaced', replaced).on('kicked', kicked)
    socket.on('room', room => setSession(s => s?.room.id === room.id ? { ...s, room } : s))
    socket.on('message', m => setSession(s => s && { ...s, messages: appendMessage(s.messages, m) }))
    if (!direct) socket.connect()
    if (ticket.current) connect()
    const hide = () => { if (direct) socket.disconnect() }
    const show = (e: PageTransitionEvent) => { if (direct && e.persisted) location.reload() }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    const timer = window.setInterval(syncClock, 12000)
    window.addEventListener('popstate', reload)
    document.addEventListener('visibilitychange', syncClock)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pagehide',hide)
      window.removeEventListener('pageshow',show)
      window.removeEventListener('popstate', reload)
      document.removeEventListener('visibilitychange', syncClock)
      socket.removeAllListeners()
      socket.disconnect()
    }
  }, [])

  async function leave() {
    if (ticket.current) remember(ticket.current, true)
    ticket.current = null
    if (socket.connected) await socket.timeout(1500).emitWithAck('leave').catch(() => null)
    socket.disconnect()
    location.replace(home)
  }

  return { session, connected, pending, error, linkId, leave, enter: (input: Create) => enter(input, linkId) }
}
