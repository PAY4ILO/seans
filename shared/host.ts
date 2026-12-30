import type {
  Ack, ClientEvents, Create, Join, Media, Member, Message, Reopen, Restore, Room, ServerEvents, Session, Share, Watch,
} from './protocol.ts'
import { appendMessage, AVATARS, REACTIONS } from './protocol.ts'
import { addToQueue, browserStore, remember, restoreLibrary, savedPosition, type Library, type LibraryStore } from './rooms.ts'
import { issueIdentity, ownsRoom, passwordDigest, randomToken } from './identity.ts'
import { parseSource, updatePlayer, validDuration } from './media.ts'
import { isBinary, readSignal, validImage } from './validation.ts'

export interface HostPeer {
  readonly connected: boolean
  readonly local: boolean
  readonly bufferedAmount: number
  onDrain?(handler: () => void): void
  on<E extends keyof ClientEvents>(event: E, handler: ClientEvents[E]): void
  on(event: 'disconnect', handler: () => void): void
  emit<E extends keyof ServerEvents>(event: E, ...args: Parameters<ServerEvents[E]>): void
  disconnect(): void
}

type Seat = {
  member: Member
  socket?: HostPeer
  drop?: () => void
  lastSeen: number
  sent: number[]
  watch?: Watch & { relay: boolean; started: boolean }
  reacted?: number
  sentImage?: number
  relayBudget?: { at: number; available: number; queued: number }
  voicePeers?: Map<Seat, string> // Only relayed pairs, pinned to the other party's voiceId.
  voiceQueued?: number
  voiceSent?: number[]
  toggles?: number[]
}
type Timer = ReturnType<typeof setTimeout>
type State = Library & {
  hostId: string
  seats: Map<string, Seat> // Private reconnect token -> seat. Never serialize these keys.
  messages: Message[]
  shares: Share[]
  attempts: number[]
  autoplay?: string
  checkpoint?: Timer
  expiry?: Timer
  handoff?: Timer
  finish?: Timer
}

function online(room: State) {
  return Array.from(room.seats.values()).filter(seat => seat.socket)
}

function snapshot(room: State): Room {
  const { id, hostId, player, title, persistent, queue, waitForAll, shares } = room
  return { id, hostId, player, title, persistent, queue, waitForAll, shares,
    protected: !!room.passwordHash, members: online(room).map(seat => seat.member) }
}

const noPermissions = { canPause: false, canManage: false, canSeek: false, canShare: false }

function removeVote(room: State, memberId: string) {
  for (const item of room.queue) item.votes = item.votes.filter(id => id !== memberId)
}

function reject(ack: unknown, error: string) {
  if (typeof ack === 'function') ack({ ok: false, error })
}

function accept(ack: Ack) {
  ack({ ok: true, data: undefined })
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
  if (seat.socket?.onDrain) budget.queued += cost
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

export function createHost(options: {
  iceServers?: RTCIceServer[]
  ttl?: number
  grace?: number
  store?: LibraryStore
  multiRoom?: boolean
} = {}) {
  const { ttl = 30 * 60_000, grace = 15_000, iceServers = [], store = browserStore, multiRoom = false } = options
  const rooms = new Map<string, State>()
  let closed = false

  function broadcast<E extends 'room' | 'message' | 'reaction'>(room: State, event: E, ...args: Parameters<ServerEvents[E]>) {
    for (const {socket} of online(room)) socket?.emit(event, ...args)
  }
  const publish = (room: State) => broadcast(room, 'room', snapshot(room))
  function save(room: State) {
    if (multiRoom && !room.persistent) return
    clearTimeout(room.checkpoint)
    try {
      store.save(room)
    } catch {
      console.error('Не удалось записать состояние комнаты. Проверьте доступное место в хранилище.')
    }
    if (room.player.playing && room.player.media?.kind !== 'screen') {
      room.checkpoint = setTimeout(() => save(room), 10_000)
    }
  }

  function expire(room: State) {
    clearTimeout(room.expiry)
    room.expiry = setTimeout(() => {
      clearTimeout(room.handoff)
      clearTimeout(room.finish)
      clearTimeout(room.checkpoint)
      rooms.delete(room.id)
    }, ttl)
  }

  function close() {
    if (closed) return
    closed = true
    for (const room of rooms.values()) {
      if (room.player.playing) save(room)
      clearTimeout(room.expiry)
      clearTimeout(room.handoff)
      clearTimeout(room.finish)
      clearTimeout(room.checkpoint)
    }
    rooms.clear()
    store.close?.()
  }

  function owner(room: State, share: Share) {
    return online(room).find(seat => seat.member.id === share.ownerId)?.socket
  }

  function unsubscribe(room: State, seat: Seat) {
    if (!seat.watch) return
    const { mediaId, attempt } = seat.watch
    const share = room.shares.find(s => s.media.id === mediaId)
    if (share) {
      owner(room, share)?.emit('share:cancel', { from: seat.member.id, mediaId, attempt })
    }
    seat.watch = undefined
  }

  function endStream(room: State, ownerId?: string) {
    const closing = room.shares.filter(s => !ownerId || s.ownerId === ownerId)
    if (!closing.length) return
    for (const seat of online(room)) {
      if (closing.some(s => s.media.id === seat.watch?.mediaId)) unsubscribe(room, seat)
    }
    room.shares = room.shares.filter(s => !closing.includes(s))
    const first = room.shares[0]
    room.player = { media: first?.media ?? null, playing: first?.playing ?? false, position: 0, updatedAt: Date.now() }
    for (const {member, watch} of online(room)) {
      if (!watch) member.ready = room.shares.some(s => s.ownerId === member.id)
    }
  }

  function selectMedia(room: State, media: Media) {
    clearTimeout(room.finish)
    remember(room)
    endStream(room)
    room.autoplay = undefined
    room.player = { media, playing: false, position: savedPosition(room, media), updatedAt: Date.now() }
    for (const {member} of online(room)) {
      member.ready = member.confirmed = false
      member.duration = null
    }
  }

  function playNext(room: State) {
    const winner = room.queue.reduce((a, b) => b.votes.length > a.votes.length ? b : a)
    room.queue.splice(room.queue.indexOf(winner), 1)
    const {id, url, name, hls} = winner
    selectMedia(room, {kind: 'url', id, url, name, hls, duration: null})
    // Start the shared clock only when the host finishes loading metadata.
    if (!room.waitForAll) room.autoplay = id
  }

  function setDuration(room: State, duration: number) {
    const media = room.player.media
    if (media?.kind !== 'url') return
    media.duration = duration
    if (room.autoplay === media.id && !room.waitForAll) {
      room.autoplay = undefined
      updatePlayer(room.player, {mediaId: media.id, action: 'play'})
    }
    scheduleEnd(room)
    save(room)
  }

  function scheduleEnd(room: State) {
    clearTimeout(room.finish)
    const player = room.player
    const duration = player.media?.duration
    if (!duration) return
    const elapsed = player.playing ? Math.max(0, Date.now() - player.updatedAt) : 0
    const remaining = (duration - player.position) * 1000 - elapsed
    if (remaining <= 0) {
      const advance = player.playing && room.queue.length && online(room).length
      player.playing = false
      player.position = duration
      player.updatedAt = Date.now()
      if (advance) playNext(room)
    } else if (player.playing) {
      room.finish = setTimeout(() => {
        if (room.player !== player) return
        scheduleEnd(room)
        if (!player.playing) {
          save(room)
          publish(room)
        }
      }, Math.ceil(remaining))
    }
  }

  function chooseHost(room: State, next = online(room)[0]) {
    endStream(room)
    for (const seat of room.seats.values()) Object.assign(seat.member, noPermissions)
    clearTimeout(room.handoff)
    room.handoff = undefined
    room.hostId = next?.member.id ?? ''
    // The previous host may have left before their browser received metadata.
    const media = room.player.media
    if (media?.kind === 'url' && media.duration === null && next?.member.duration) {
      setDuration(room, next.member.duration)
    }
  }

  function connect(socket: HostPeer) {
    if (closed) return socket.disconnect()
    let current: { room: State; token: string; seat: Seat } | undefined
    socket.onDrain?.(() => {
      if (current?.seat.socket !== socket) return
      if (current.seat.relayBudget) current.seat.relayBudget.queued = 0
      current.seat.voiceQueued = 0
    })

    function authorized(ack: unknown, hostOnly = false) {
      if (typeof ack !== 'function') return
      if (closed || !current || current.seat.socket !== socket) {
        reject(ack, 'Сначала войдите в комнату.')
      } else if (hostOnly && current.seat.member.id !== current.room.hostId) {
        reject(ack, 'Управлять просмотром может только ведущий.')
      } else {
        return current
      }
    }

    let entering = false
    async function enter(
      input: Create & Partial<Join>,
      create: boolean,
      ack: Ack<Session>,
      backup?: Restore | Reopen,
    ) {
      if (typeof ack !== 'function') return
      if (closed || !socket.connected) return
      if (create && !socket.local) return reject(ack, 'Запустить комнату можно только на устройстве создателя.')
      if (current || entering) return reject(ack, 'Вход уже выполнен или выполняется.')
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      if (!name || name.length > 24 || /[\u0000-\u001f\u007f]/.test(name)) {
        return reject(ack, 'Введите ник от 1 до 24 символов.')
      }
      const password = input.password ?? ''
      if (typeof password !== 'string' || password.length > 128 || (create && password && password.length < 4)) {
        return reject(ack, 'Введите пароль от 4 до 128 символов.')
      }
      entering = true
      try {
        await admit(input, name, password, create, ack, backup)
      } catch {
        reject(ack, 'Не удалось открыть комнату. Попробуйте позже.')
      } finally {
        entering = false
      }
    }

    async function admit(input: Create & Partial<Join>, name: string, password: string, create: boolean, ack: Ack<Session>, backup?: Restore | Reopen) {
      const now = Date.now()
      let room: State | undefined
      let recoveryKey: string | undefined
      if (backup && !(await ownsRoom(backup.roomId, backup.recoveryKey))) return reject(ack, 'Неверный ключ восстановления.')
      if (backup && !('player' in backup)) {
        const id = backup.roomId
        const data = store.load(id)
        if (!data) return reject(ack, 'В этом браузере нет сохранённой комнаты.')
        if (rooms.has(id)) return reject(ack, 'Комната уже открыта.')
        recoveryKey = backup.recoveryKey
        room = { ...data, hostId: '', seats: new Map(), messages: [], shares: [], attempts: [] }
        rooms.set(room.id, room)
      } else if (create) {
        const title = typeof input.title === 'string' ? input.title.trim() : ''
        if (title.length > 48 || /[\u0000-\u001f\u007f]/.test(title)) return reject(ack, 'Название комнаты должно быть не длиннее 48 символов.')
        const persistent = !!backup || input.persistent === true
        const identity = backup ? { id: backup.roomId, recoveryKey: backup.recoveryKey }
          : persistent || !multiRoom ? await issueIdentity() : { id: randomToken(16), recoveryKey: undefined }
        const id = identity.id
        recoveryKey = identity.recoveryKey
        const passwordHash = password ? await passwordDigest(password) : undefined
        if (closed || !socket.connected || passwordHash === null) return
        if (!multiRoom && rooms.size) return reject(ack, 'Комната уже открыта.')
        if (backup && (rooms.has(id) || store.load(id))) return reject(ack, 'Комната уже существует. Войдите по приглашению.')
        room = {
          id, hostId: '',
          title: title || 'Комната ' + name, persistent, passwordHash,
          seats: new Map(), messages: [], shares: [], attempts: [],
          queue: [], waitForAll: false, bookmarks: new Map(),
          player: { media: null, playing: false, position: 0, updatedAt: now },
        }
        if (backup) {
          const error = restoreLibrary(room, backup)
          if (error) return reject(ack, error)
        }
        if (room.persistent || !multiRoom) store.save(room)
        rooms.set(room.id, room)
      } else {
        const id = typeof input.roomId === 'string' ? input.roomId : ''
        room = rooms.get(id)
        if (!room && multiRoom && /^[\w-]{22}$/.test(id)) {
          const data = store.load(id)
          if (data) {
            room = { ...data, hostId: '', seats: new Map(), messages: [], shares: [], attempts: [] }
            rooms.set(room.id, room)
            expire(room)
          }
        }
        if (!room) return reject(ack, 'Комната не найдена или уже закрыта. Проверьте ссылку.')
        for (const [key, seat] of room.seats) {
          if (!seat.socket && now - seat.lastSeen >= ttl) room.seats.delete(key)
        }
      }
      let token = input.token ?? ''
      let seat = room.seats.get(token)
      if (!seat) {
        if (!create && room.passwordHash) {
          if (!password) return reject(ack, 'Введите пароль комнаты.')
          room.attempts = room.attempts.filter(at => now - at < 30_000)
          if (room.attempts.length >= 10) return reject(ack, 'Слишком много попыток. Повторите через 30 секунд.')
          room.attempts.push(now)
          if (!await passwordDigest(password, room.passwordHash)) return reject(ack, 'Неверный пароль комнаты.')
          if (!socket.connected || rooms.get(room.id) !== room) return reject(ack, 'Попробуйте войти снова.')
          room.attempts.splice(room.attempts.indexOf(now), 1)
        }
        token = randomToken(32)
        seat = {
          member: {
            id: crypto.randomUUID(), name, avatar: AVATARS.includes(input.avatar ?? '') ? input.avatar! : AVATARS[0],
            ready: false, confirmed: false, duration: null, voiceId: null, muted: true, ...noPermissions,
          },
          lastSeen: now, sent: [],
        }
        room.seats.set(token, seat)
      }
      clearTimeout(room.expiry)
      // Replace an old transport atomically, including a refresh before ping timeout.
      const old = seat.socket
      endStream(room, seat.member.id)
      unsubscribe(room, seat)
      leaveVoice(seat)
      if (seat.relayBudget) seat.relayBudget.queued = 0
      seat.socket = socket
      seat.drop = () => leave(true)
      seat.member = { ...seat.member, ready: false, confirmed: false, duration: null }
      current = { room, token, seat }
      old?.emit('replaced')
      old?.disconnect()
      if (room.hostId === seat.member.id) {
        clearTimeout(room.handoff)
        room.handoff = undefined
      } else if (!room.handoff && !online(room).some(s => s.member.id === room.hostId)) {
        chooseHost(room)
      }
      ack({ ok: true, data: {
        room: snapshot(room), token, selfId: seat.member.id, recoveryKey,
        messages: [...room.messages], iceServers, now: Date.now(),
      } })
      publish(room)
    }

    function leave(explicit: boolean) {
      if (closed || !current || current.seat.socket !== socket) return
      const { room, token, seat } = current
      current = undefined
      unsubscribe(room, seat)
      endStream(room, seat.member.id)
      removeVote(room, seat.member.id)
      leaveVoice(seat)
      seat.socket = undefined
      seat.drop = undefined
      seat.lastSeen = Date.now()
      if (explicit) room.seats.delete(token)
      if (seat.member.id === room.hostId) {
        if (explicit) chooseHost(room)
        else {
          room.handoff = setTimeout(() => {
            chooseHost(room)
            publish(room)
          }, grace)
        }
      }
      if (online(room).length === 0) {
        room.autoplay = undefined
        if (room.player.media && room.player.playing) {
          updatePlayer(room.player, {mediaId: room.player.media.id, action: 'pause'})
          clearTimeout(room.finish)
        }
        save(room)
        expire(room)
      }
      publish(room)
    }

    socket.on('create', (input, ack) => enter(input, true, ack))
    socket.on('restore', (input, ack) => enter(input, true, ack, input))
    socket.on('reopen', (input, ack) => enter(input, true, ack, input))
    socket.on('join', (input, ack) => enter(input, false, ack))
    socket.on('disconnect', () => leave(false))
    socket.on('leave', ack => {
      if (!authorized(ack)) return
      leave(true)
      accept(ack)
    })
    socket.on('clock', ack => { if (typeof ack === 'function') ack(Date.now()) })

    socket.on('source', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat: {member} } = ctx
      if (member.id !== room.hostId && !(input?.kind === 'screen' && member.canShare)) {
        return reject(ack, 'Для этого действия нужно разрешение ведущего.')
      }
      const media = parseSource(input)
      if (typeof media === 'string') return reject(ack, media)
      if (media.kind === 'screen') {
        endStream(room, member.id)
        if (!room.shares.length) selectMedia(room, media)
        room.shares.push({media, ownerId: member.id, playing: false})
        member.ready = true
      } else {
        selectMedia(room, media)
      }
      save(room)
      ack({ ok: true, data: media })
      publish(room)
    })

    socket.on('queue:add', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const {room} = ctx
      const error = addToQueue(room, input)
      if (error) return reject(ack, error)
      save(room)
      publish(room)
      accept(ack)
    })
    socket.on('queue:vote', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const {room, seat: {member}} = ctx
      const item = room.queue.find(item => item.id === input?.id)
      if (!item) return reject(ack, 'Видео уже нет в очереди.')
      const undo = item.votes.includes(member.id)
      removeVote(room, member.id)
      if (!undo) item.votes.push(member.id)
      publish(room)
      accept(ack)
    })
    socket.on('queue:remove', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const {room} = ctx
      const index = room.queue.findIndex(item => item.id === input?.id)
      if (index < 0) return reject(ack, 'Видео уже нет в очереди.')
      room.queue.splice(index, 1)
      save(room)
      publish(room)
      accept(ack)
    })
    socket.on('queue:next', ack => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const {room} = ctx
      if (!room.queue.length) return reject(ack, 'Очередь пуста.')
      playNext(room)
      save(room)
      publish(room)
      accept(ack)
    })
    socket.on('waitForAll', (input, ack) => {
      const ctx = authorized(ack, true)
      if (!ctx) return
      const {room} = ctx
      if (typeof input?.enabled !== 'boolean') return reject(ack, 'Выберите режим готовности.')
      if (room.waitForAll !== input.enabled) {
        room.waitForAll = input.enabled
        room.autoplay = undefined
        for (const {member} of online(room)) member.confirmed = false
        save(room)
        publish(room)
      }
      accept(ack)
    })
    socket.on('confirm', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const {room, seat: {member}} = ctx
      const media = room.player.media
      if (!room.waitForAll || !media || media.kind === 'screen' || media.id !== input?.mediaId ||
          typeof input.confirmed !== 'boolean' || !member.ready) return reject(ack, 'Сначала загрузите видео.')
      member.confirmed = input.confirmed
      publish(room)
      accept(ack)
    })

    function managedMember(room: State, actor: Member, id: string) {
      const target = online(room).find(s => s.member.id === id)
      if (!target || id === actor.id || id === room.hostId) return
      if (actor.id === room.hostId || (actor.canManage && !target.member.canManage)) return target
    }
    socket.on('permission', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const target = managedMember(ctx.room, ctx.seat.member, input?.memberId)
      if (!target) return reject(ack, 'Участник недоступен.')
      const keys = (['canPause', 'canSeek', 'canShare', 'canManage'] as const).filter(key => input[key] !== undefined)
      if (!keys.length || keys.some(key => typeof input[key] !== 'boolean') ||
          (ctx.room.hostId !== ctx.seat.member.id && input.canManage === true)) {
        return reject(ack, 'Нельзя назначить эти права.')
      }
      for (const key of keys) target.member[key] = input[key]!
      if (!target.member.canShare) endStream(ctx.room, target.member.id)
      publish(ctx.room)
      accept(ack)
    })

    socket.on('kick', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const target = managedMember(ctx.room, ctx.seat.member, input?.memberId)
      if (!target) return reject(ack, 'Участник недоступен.')
      if (!multiRoom && target.socket?.local) return reject(ack, 'Комната работает на устройстве создателя. Исключить его нельзя.')
      target.socket?.emit('kicked')
      target.drop?.()
      accept(ack)
    })

    socket.on('control', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat } = ctx
      const toggle = input?.action === 'play' || input?.action === 'pause'
      const share = room.shares.find(s => s.media.id === input?.mediaId)
      if (seat.member.id !== room.hostId && !(seat.member.canPause && toggle) &&
          !(seat.member.canSeek && input?.action === 'seek') && share?.ownerId !== seat.member.id) {
        return reject(ack, 'Для этого действия нужно разрешение ведущего.')
      }
      if (share) {
        const {media} = share
        if (!toggle || !media.remote) return reject(ack, 'Плеер вкладки недоступен.')
        const host = owner(room, share)
        if (!host) return reject(ack, 'Ведущий отключился.')
        seat.toggles = (seat.toggles || []).filter(t=>Date.now()-t<1500)
        if (seat.toggles.length >= 5) return reject(ack, 'Подождите немного.')
        seat.toggles.push(Date.now())
        // Confirm the source player's actual response. Never pause the WebRTC receiver.
        let pending = true
        const timeout = setTimeout(() => {
          pending = false
          reject(ack, 'Нет связи с плеером вкладки.')
        }, 4200)
        host.emit('share:command', { mediaId: media.id, action: input.action }, reply => {
          if (!pending || closed) return
          pending = false
          clearTimeout(timeout)
          if (!room.shares.includes(share) || !media.remote || !reply) return reject(ack, 'Нет связи с плеером вкладки.')
          if (!reply.ok) return reject(ack, typeof reply.error === 'string' ? reply.error.slice(0, 180) : 'Не удалось управлять вкладкой.')
          if (typeof reply.data?.playing !== 'boolean') return reject(ack, 'Плеер не ответил.')
          setPlaying(room, share, reply.data.playing)
          publish(room)
          accept(ack)
        })
        return
      }
      if (input?.action === 'play' && room.waitForAll && online(room).some(s => !s.member.confirmed)) {
        return reject(ack, 'Дождитесь готовности всех участников.')
      }
      const error = updatePlayer(room.player, input)
      if (error) return reject(ack, error)
      room.autoplay = undefined
      scheduleEnd(room)
      save(room)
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
      if (!member.ready) member.confirmed = false
      member.duration = duration
      if (member.id === room.hostId && media.kind === 'url' && duration !== null) {
        setDuration(room, duration)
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

    socket.on('reaction', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      if (!REACTIONS.includes(input?.emoji)) return reject(ack, 'Выберите реакцию из списка.')
      const now = Date.now()
      if (now - (ctx.seat.reacted ?? 0) < 400) return reject(ack, 'Подождите немного.')
      ctx.seat.reacted = now
      broadcast(ctx.room, 'reaction', {memberId: ctx.seat.member.id, emoji: input.emoji})
      accept(ack)
    })
    socket.on('chat', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat } = ctx
      const now = Date.now()
      const text = typeof input?.text === 'string' ? input.text.trim() : ''
      const image = input?.image
      if ((!text && !image) || text.length > 1000) return reject(ack, 'Введите сообщение от 1 до 1000 символов.')
      seat.sent = seat.sent.filter(t => now - t < 5000)
      if (seat.sent.length >= 5) return reject(ack, 'Слишком много сообщений. Подождите несколько секунд.')
      if (image !== undefined) {
        if (now - (seat.sentImage ?? 0) < 2000) return reject(ack, 'Изображения можно отправлять раз в две секунды.')
        if (!validImage(image)) return reject(ack, 'Нужно изображение PNG, JPEG, WebP или GIF до 512 КБ.')
        seat.sentImage = now
      }
      seat.sent.push(now)
      const message: Message = {
        id: crypto.randomUUID(), senderId: seat.member.id, name: seat.member.name, avatar: seat.member.avatar, text, image, at: now,
      }
      room.messages = appendMessage(room.messages, message)
      broadcast(room, 'message', message)
      accept(ack)
    })

    function setPlaying(room: State, share: Share, playing: boolean) {
      share.playing = playing
      if (room.player.media === share.media) {
        room.player.playing = playing
        room.player.updatedAt = Date.now()
      }
    }
    socket.on('share:state', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room } = ctx
      const share = room.shares.find(s => s.media.id === input?.mediaId)
      if (!share || share.ownerId !== ctx.seat.member.id ||
          typeof input.enabled !== 'boolean' || typeof input.playing !== 'boolean') return reject(ack, 'Показ завершён.')
      share.media.remote = input.enabled
      setPlaying(room, share, input.enabled && input.playing)
      publish(room)
      accept(ack)
    })

    socket.on('share:stop', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const share = ctx.room.shares.find(s => s.media.id === input?.mediaId)
      if (!share || (ctx.seat.member.id !== share.ownerId && ctx.seat.member.id !== ctx.room.hostId)) {
        return reject(ack, 'Показ недоступен.')
      }
      endStream(ctx.room, share.ownerId)
      publish(ctx.room)
      accept(ack)
    })
    socket.on('share:ready', (input, ack) => {
      const ctx = authorized(ack)
      if (!ctx) return
      const share = ctx.room.shares.find(s => s.media.id === input?.mediaId)
      if (!share || typeof input.ready !== 'boolean') {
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
      const share = room.shares.find(s => s.media.id === input?.mediaId)
      const host = share && owner(room, share)
      if (!share || !host || host === socket ||
          typeof input.attempt !== 'string' || !/^[\w-]{1,64}$/.test(input.attempt)) return reject(ack, 'Показ недоступен.')
      const relay = event === 'share:relay'
      if (relay && online(room).filter(s => s !== seat && s.watch?.relay).length >= 6) {
        return reject(ack, 'Через сервер уже смотрят 6 зрителей.')
      }
      unsubscribe(room, seat)
      seat.watch = { mediaId: share.media.id, attempt: input.attempt, relay, started: false }
      host.emit(event, { from: seat.member.id, mediaId: share.media.id, attempt: input.attempt })
      accept(ack)
    }
    socket.on('share:watch', (input, ack) => subscribe('share:watch', input, ack))
    socket.on('share:relay', (input, ack) => subscribe('share:relay', input, ack))
    socket.on('share:cancel', input => {
      if (!current || current.seat.socket !== socket) return
      const { room, seat } = current
      if (seat.watch && seat.watch.mediaId === input?.mediaId && seat.watch.attempt === input.attempt) unsubscribe(room, seat)
    })
    socket.on('share:part', input => {
      if (!current || current.seat.socket !== socket) return
      const { room, seat } = current
      const share = room.shares.find(s => s.media.id === input?.mediaId)
      if (!share || share.ownerId !== seat.member.id) return
      const target = online(room).find(s => s.member.id === input.to)
      if (!target?.socket || !target.watch?.relay || target.watch.mediaId !== input.mediaId || target.watch.attempt !== input.attempt) return
      const { mediaId, attempt, data, mime, error } = input
      if (!isBinary(input.data) || data.byteLength > 48 * 1024) return
      if (error !== undefined && typeof error !== 'boolean') return
      if (error) {
        if (data.byteLength || mime !== undefined) return
      } else {
        if (!data.byteLength) return
        if (target.watch.started ? mime !== undefined :
          mime !== 'video/webm;codecs=vp8,opus' && mime !== 'video/webm;codecs=vp8') return
      }
      if (error || target.socket.bufferedAmount > relayBurst || !allowPart(target, data.byteLength)) {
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
      const share = room.shares.find(s => s.media.id === input?.mediaId)
      if (!share || !input.attempt) return
      const target = online(room).find(s => s.member.id === input.to)
      if (!target || target === seat) return
      const sending = seat.member.id === share.ownerId
      const watch = (sending ? target : seat).watch
      if ((!sending && target.member.id !== share.ownerId) || watch?.relay ||
          watch?.mediaId !== input.mediaId || watch.attempt !== input.attempt) return
      const data = readSignal(input.data)
      if (!data || ('description' in data && data.description.type !== (sending ? 'offer' : 'answer'))) return
      target.socket?.emit('share:signal', { from: seat.member.id, mediaId: share.media.id, attempt: input.attempt, data })
    })

    socket.on('voice:join', ack => {
      const ctx = authorized(ack)
      if (!ctx) return
      const { room, seat: { member } } = ctx
      if (!member.voiceId && online(room).filter(s => s.member.voiceId).length >= 6) {
        return reject(ack, 'В голосовом чате уже 6 участников.')
      }
      member.voiceId ??= crypto.randomUUID()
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
          input.data?.byteLength !== voiceFrameBytes || !isBinary(input.data) || !allowVoiceFrame(seat)) return
      for (const [peer, peerVoiceId] of seat.voicePeers) {
        if (!peer.socket || peer.member.voiceId !== peerVoiceId || peer.voicePeers?.get(seat) !== voiceId) continue
        // Avoid volatile emits: polling is writable only while a GET is pending.
        // Bound each recipient's queue to about 400 ms even with five talkers.
        const queued = peer.voiceQueued ?? 0
        if (queued >= 10 * peer.voicePeers.size) continue
        if (peer.socket.bufferedAmount > 64 * 1024) continue
        if (peer.socket.onDrain) peer.voiceQueued = queued + 1
        peer.socket.emit('voice:audio', { from: id, voiceId, data: input.data })
      }
    })
  }

  return { connect, close }
}
