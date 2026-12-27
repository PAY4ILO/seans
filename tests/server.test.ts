import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { io as connect } from 'socket.io-client'
import { createWatchServer } from '../server/server.ts'
import type { Connection, RelayPart, Result, Room, Session } from '../shared/protocol.ts'

function ok<T>(result: Result<T>): T {
  if (!result.ok) assert.fail(result.error)
  return result.data
}

async function fixture(t: TestContext, options: Parameters<typeof createWatchServer>[0] = {}) {
  const { httpServer, io } = createWatchServer({ iceServers: [], ...options })
  const clients: Connection[] = []
  t.after(async () => {
    for (const client of clients) client.disconnect()
    await io.close()
  })
  httpServer.listen(0, '127.0.0.1')
  await once(httpServer, 'listening')
  const address = httpServer.address()
  assert(address && typeof address === 'object')

  const client = async (transport: 'websocket' | 'polling' = 'websocket') => {
    const socket: Connection = connect('http://127.0.0.1:' + address.port, {
      forceNew: true, transports: [transport], reconnection: false, ackTimeout: 2000,
    })
    clients.push(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    return socket
  }
  const host = await client()
  const session = ok(await host.emitWithAck('create', { name: 'Лена' }))
  const roomId = session.room.id
  const join = async (name = 'Вася', token?: string) => {
    const socket = await client()
    const data = ok(await socket.emitWithAck('join', { roomId, name, token }))
    return { socket, ...data }
  }
  return { host, roomId, session, client, join }
}

function untilRoom(socket: Connection, predicate: (room: Room) => boolean) {
  return new Promise<Room>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Нет ожидаемого состояния комнаты')), 2000)
    socket.on('room', function received(room) {
      if (!predicate(room)) return
      clearTimeout(timer)
      socket.off('room', received)
      resolve(room)
    })
  })
}

test('Приглашение, серверный таймлайн, поздний вход и права гостя', async t => {
  const { host, roomId, session, client, join } = await fixture(t)
  assert.match(roomId, /^[\w-]{22}$/)
  const stranger = await client()
  assert.equal((await stranger.emitWithAck('join', { roomId: 'invalid', name: 'Ник' })).ok, false)
  assert.equal((await stranger.emitWithAck('chat', { text: 'Нет комнаты' })).ok, false)
  const guest = await join()
  assert.equal(guest.room.hostId, session.selfId)
  assert(!JSON.stringify(guest.room).includes(session.token))
  assert.notEqual(guest.token, session.token)
  assert.equal(guest.room.members.length, 2)
  const source = { kind: 'url', url: 'https://example.org/one%20two.MP4?key=1' } as const
  assert.equal((await guest.socket.emitWithAck('source', source)).ok, false)
  assert.equal((await guest.socket.emitWithAck('transfer', { memberId: guest.selfId })).ok, false)
  for (const url of ['javascript:1', 'ftp://a/test.mp4', 'https://user:pass@a/x.mp4']) {
    assert.equal((await host.emitWithAck('source', { kind: 'url', url })).ok, false)
  }
  const media = ok(await host.emitWithAck('source', source))
  const mediaId = media.id
  assert.equal(media.name, 'one two.MP4')
  ok(await guest.socket.emitWithAck('ready', { mediaId, duration: 12 }))
  ok(await host.emitWithAck('ready', { mediaId, duration: 80 }))
  const playing = untilRoom(guest.socket, r => r.player.playing)
  ok(await host.emitWithAck('control', { mediaId, action: 'seek', position: 32 }))
  ok(await host.emitWithAck('control', { mediaId, action: 'play' }))
  const { player } = await playing
  assert.equal(player.position, 32)
  assert.equal(player.media?.duration, 80)
  assert.equal((await stranger.emitWithAck('control', { mediaId, action: 'pause' })).ok, false)
  assert.equal((await guest.socket.emitWithAck('control', { mediaId, action: 'pause' })).ok, false)
  assert.equal((await guest.socket.emitWithAck('control', { mediaId, action: 'seek', position: 3 })).ok, false)
  const memberId=guest.selfId
  assert.equal((await guest.socket.emitWithAck('permission',{memberId,canPause:true})).ok,false)
  ok(await host.emitWithAck('permission',{memberId,canPause:true}))
  ok(await guest.socket.emitWithAck('control',{mediaId,action:'pause'}))
  assert.equal((await guest.socket.emitWithAck('control',{mediaId,action:'seek',position:1})).ok,false)
  ok(await guest.socket.emitWithAck('control',{mediaId,action:'play'}))
  ok(await host.emitWithAck('permission',{memberId,canPause:false}))
  assert.equal((await guest.socket.emitWithAck('control',{mediaId,action:'pause'})).ok,false)
  await wait(45)
  const late = await join('Юля')
  assert.equal(late.room.player.playing,true)
  assert(late.now - late.room.player.updatedAt >= 30)
  assert((await host.emitWithAck('clock')) >= late.now)
  const paused = untilRoom(late.socket, r => !r.player.playing)
  ok(await host.emitWithAck('control', { mediaId, action: 'pause' }))
  assert((await paused).player.position >= 32.03)
})

test('Локальный режим, готовность, смена ведущего, конец записи и защита от устаревших команд', async t => {
  const { host, join } = await fixture(t)
  const guest = await join()
  const media = ok(await host.emitWithAck('source', { kind: 'local', name: 'Копия.mp4', duration: 15 }))
  const mediaId = media.id
  assert.equal('url' in media, false)
  ok(await host.emitWithAck('ready', { mediaId, duration: 15 }))
  const ready = untilRoom(host, r => r.members.every(m => m.ready))
  ok(await guest.socket.emitWithAck('ready', { mediaId, duration: 95 }))
  assert.deepEqual((await ready).members.map(m => m.duration), [15, 95])
  ok(await host.emitWithAck('transfer', { memberId: guest.selfId }))
  assert.equal((await host.emitWithAck('control', { mediaId, action: 'play' })).ok, false)
  ok(await guest.socket.emitWithAck('control', { mediaId, action: 'seek', position: 14.91 }))
  const finished = untilRoom(host, r => !r.player.playing && r.player.position === 15)
  ok(await guest.socket.emitWithAck('control', { mediaId, action: 'play' }))
  await finished
  const changed = untilRoom(host, r => r.player.media?.id !== mediaId)
  ok(await guest.socket.emitWithAck('source', { kind: 'url', url: 'http://localhost/next.webm' }))
  assert((await changed).members.every(m => !m.ready && m.duration === null))
  assert.equal((await guest.socket.emitWithAck('control', { mediaId, action: 'play' })).ok, false)
  assert.equal((await guest.socket.emitWithAck('ready', { mediaId, duration: 90 })).ok, false)
})

test('Возврат ведущего, замена старого соединения и передача после обрыва', async t => {
  const { host, session, join } = await fixture(t, { grace: 250 })
  const guest = await join()
  const lost = untilRoom(guest.socket, r => r.members.length === 1)
  host.disconnect()
  assert.equal((await lost).hostId, session.selfId)
  const back = await join('Лена', session.token)
  assert.equal(back.selfId, session.selfId)
  assert.equal(back.room.hostId, back.selfId)
  const replaced = new Promise<void>(resolve => back.socket.once('replaced', resolve))
  const fresh = await join('Лена', session.token)
  await replaced
  assert.equal(fresh.room.members.length, 2)
  const handoff = untilRoom(guest.socket, r => r.hostId === guest.selfId)
  fresh.socket.disconnect()
  await handoff
  const later = await join('Лена', session.token)
  assert.equal(later.room.hostId, guest.selfId)
  const takeover = untilRoom(later.socket, r => r.hostId === later.selfId)
  ok(await guest.socket.emitWithAck('leave'))
  await takeover
  assert.equal((await guest.socket.emitWithAck('chat', { text: 'После выхода' })).ok, false)
})

test('Ведущий вышел до загрузки видео, новый ведущий уже готов', async t => {
  const { host, join } = await fixture(t)
  const next = await join()
  const media = ok(await host.emitWithAck('source', { kind: 'url', url: 'https://example.org/film.mp4' }))
  ok(await next.socket.emitWithAck('ready', { mediaId: media.id, duration: 100 }))
  const transferred = untilRoom(next.socket, r => r.hostId === next.selfId)
  ok(await host.emitWithAck('leave'))
  const { player } = await transferred
  assert.equal(player.media?.duration, 100)
})

test('Удаление пустой комнаты по таймеру', async t => {
  const { host, session, roomId, client, join } = await fixture(t, { grace: 10, ttl: 150 })
  host.disconnect()
  await wait(30)
  const back = await join('Лена', session.token)
  assert.equal(back.room.hostId, session.selfId)
  ok(await back.socket.emitWithAck('leave'))
  await wait(200)
  assert.equal((await (await client()).emitWithAck('join', { roomId, name: 'Петя' })).ok, false)
})

test('Доставка, история, изоляция чата и лимит при переподключении', async t => {
  const { host, session, client, join } = await fixture(t)
  const guest = await join()
  const stranger = await client()
  ok(await stranger.emitWithAck('create', { name: 'Ник' }))
  const own: string[] = [], other: string[] = [], unrelated: string[] = []
  host.on('message', m => own.push(m.text))
  guest.socket.on('message', m => other.push(m.text))
  stranger.on('message', m => unrelated.push(m.text))
  for (let i = 1; i <= 5; i++) ok(await host.emitWithAck('chat', { text: 'Сообщение ' + i }))
  assert.equal((await host.emitWithAck('chat', { text: 'Лишнее' })).ok, false)
  host.disconnect()
  const back = await join('Лена', session.token)
  assert.equal((await back.socket.emitWithAck('chat', { text: 'Повтор' })).ok, false)
  assert.equal(own.length, 5)
  assert.deepEqual(own, other)
  assert.deepEqual(own, back.messages.map(m => m.text))
  assert.deepEqual(unrelated, [])
})

test('Резервная трансляция передаёт WebM только подписанному зрителю от ведущего', async t => {
  const { host, join, client } = await fixture(t)
  const viewer = await join()
  const other = await join('Юля')
  const stranger = await client()
  const mediaId = ok(await host.emitWithAck('source', { kind: 'screen' })).id
  const watch = { mediaId, attempt: 'a1' }
  const mime = 'video/webm;codecs=vp8,opus'
  const header = { ...watch, to: viewer.selfId, mime, data: Uint8Array.of(26, 69, 223, 163).buffer }
  const part = { ...watch, to: viewer.selfId, data: Uint8Array.of(24, 83, 128, 103).buffer }
  const received: RelayPart[] = [], leaks: RelayPart[] = [], requests: unknown[] = [], cancelled: unknown[] = []
  viewer.socket.on('share:part', p => received.push(p))
  other.socket.on('share:part', p => leaks.push(p))
  stranger.on('share:part', p => leaks.push(p))
  host.on('share:relay', request => requests.push(request))
  host.on('share:cancel', request => cancelled.push(request))
  // Ordered acknowledgements on each transport ensure every earlier packet was handled.
  const flush = async (viewerSocket = viewer.socket) => {
    await host.emitWithAck('clock')
    await Promise.all([viewerSocket, other.socket, stranger].map(s => s.emitWithAck('clock')))
  }
  assert.equal((await stranger.emitWithAck('share:relay', watch)).ok, false)
  ok(await stranger.emitWithAck('create', { name: 'Чужой' }))
  assert.equal((await stranger.emitWithAck('share:relay', watch)).ok, false)
  assert.equal((await host.emitWithAck('share:relay', watch)).ok, false)
  assert.equal((await viewer.socket.emitWithAck('share:relay', { ...watch, attempt: '' })).ok, false)
  host.emit('share:part', header)
  await flush()
  assert.equal(received.length, 0)
  ok(await viewer.socket.emitWithAck('share:relay', watch))
  await host.emitWithAck('clock')
  assert.deepEqual(requests, [{ ...watch, from: viewer.selfId }])
  stranger.emit('share:part', header)
  other.socket.emit('share:part', header)
  other.socket.emit('share:cancel', watch)
  viewer.socket.emit('share:cancel', { ...watch, attempt: 'old' })
  host.emit('share:part', part)
  host.emit('share:part', { ...header, to: other.selfId })
  host.emit('share:part', { ...header, attempt: 'old' })
  host.emit('share:part', { ...header, mediaId: 'old' })
  host.emit('share:part', { ...header, mime: 'text/html' })
  host.emit('share:part', { ...header, data: new ArrayBuffer(48 * 1024 + 1) })
  await flush()
  assert.equal(received.length, 0)
  assert.equal(cancelled.length, 0)
  host.emit('share:part', header)
  host.emit('share:part', header) // duplicate initialization
  host.emit('share:part', part)
  await flush()
  assert.deepEqual(received.map(p => [p.mime, ...new Uint8Array(p.data)]), [
    [mime, 26, 69, 223, 163], [undefined, 24, 83, 128, 103],
  ])
  assert.deepEqual(leaks, [])
  viewer.socket.emit('share:cancel', watch)
  await viewer.socket.emitWithAck('clock')
  host.emit('share:part', part)
  await flush()
  assert.deepEqual(cancelled, [{ ...watch, from: viewer.selfId }])
  ok(await viewer.socket.emitWithAck('share:relay', watch))
  ok(await viewer.socket.emitWithAck('share:watch', watch))
  host.emit('share:part', header)
  await flush()
  assert.equal(received.length, 2)
  ok(await viewer.socket.emitWithAck('share:relay', watch))
  const back = await join('Вася', viewer.token)
  back.socket.on('share:part', p => received.push(p))
  host.emit('share:part', header)
  await flush(back.socket)
  assert.equal(received.length, 2)
  ok(await back.socket.emitWithAck('share:relay', watch))
  host.emit('share:part', { ...part, error: true, data: new ArrayBuffer(0) })
  host.emit('share:part', header)
  await flush(back.socket)
  assert.equal(received.length, 3)
  assert.equal(received[2].error, true)
  assert.equal(received[2].data.byteLength, 0)
  ok(await back.socket.emitWithAck('share:relay', watch))
  ok(await host.emitWithAck('share:stop', { mediaId }))
  host.emit('share:part', header)
  await flush(back.socket)
  assert.equal(received.length, 3)
  assert.deepEqual(leaks, [])
})

test('Превышение лимита трансляции завершает только один поток и сохраняет чат', async t => {
  const { host, join } = await fixture(t)
  const viewer = await join()
  const other = await join('Юля')
  const mediaId = ok(await host.emitWithAck('source', { kind: 'screen' })).id
  const watch = { mediaId, attempt: 'a1' }
  for (const guest of [viewer, other]) ok(await guest.socket.emitWithAck('share:relay', watch))
  const cancelled: unknown[] = []
  const delivered: boolean[] = [], normal: boolean[] = []
  host.on('share:cancel', request => cancelled.push(request))
  viewer.socket.on('share:part', p => delivered.push(Boolean(p.error)))
  other.socket.on('share:part', p => normal.push(Boolean(p.error)))
  const block = { ...watch, to: viewer.selfId, data: new ArrayBuffer(48 * 1024) }
  const mime = 'video/webm;codecs=vp8'
  host.emit('share:part', { ...block, mime })
  for (let i = 0; i < 47; i++) host.emit('share:part', block)
  host.emit('share:part', { ...block, to: other.selfId, mime })
  await host.emitWithAck('clock')
  ok(await viewer.socket.emitWithAck('chat', { text: 'Чат работает' }))
  await other.socket.emitWithAck('clock')
  assert.deepEqual(cancelled, [{ ...watch, from: viewer.selfId }])
  assert.equal(delivered[0], false)
  assert.equal(delivered.indexOf(true), delivered.length - 1)
  assert.deepEqual(normal, [false])
})

test('До шести голосовых участников, отправка только адресату в своей комнате', async t => {
  const iceServers = [{ urls: 'stun:example.org:3478' }]
  const { host, session, join, client } = await fixture(t, { iceServers })
  assert.deepEqual(session.iceServers, iceServers)
  const peer = await join()
  const hostVoice = ok(await host.emitWithAck('voice:join'))
  const peerVoice = ok(await peer.socket.emitWithAck('voice:join'))
  const guests: (Session & { socket: Connection })[] = []
  for (let i = 0; i < 5; i++) guests.push(await join('Гость ' + i))
  for (const g of guests.slice(0, 4)) ok(await g.socket.emitWithAck('voice:join'))
  assert.equal((await guests[4].socket.emitWithAck('voice:join')).ok, false)
  const unmuted = untilRoom(peer.socket, r => r.members.some(m => !m.muted))
  ok(await host.emitWithAck('voice:mute', { muted: false }))
  assert.deepEqual((await unmuted).members.map(m => m.muted), [false, true, true, true, true, true, true])
  const outsider = await client()
  ok(await outsider.emitWithAck('create', { name: 'Чужой' }))
  ok(await outsider.emitWithAck('voice:join'))
  const signal = {
    to: peer.selfId, voiceId: peerVoice.voiceId,
    data: { description: { type: 'offer', sdp: 'v=0' } },
  } as const
  const received: unknown[] = []
  peer.socket.on('voice:signal', data => received.push(data))
  outsider.emit('voice:signal', signal)
  guests[4].socket.emit('voice:signal', signal)
  host.emit('voice:signal', { ...signal, voiceId: 'expired' })
  host.emit('voice:signal', signal)
  const left = untilRoom(peer.socket, r => !r.members.find(m => m.id === session.selfId)?.voiceId)
  ok(await host.emitWithAck('voice:leave'))
  await left
  ok(await guests[4].socket.emitWithAck('voice:join'))
  assert.deepEqual(received, [{ from: session.selfId, voiceId: hostVoice.voiceId, data: signal.data }])
})

function listenVoice(socket: Connection) {
  const peers: unknown[] = []
  const frames: unknown[] = []
  socket.on('voice:relay', peer => peers.push(peer))
  socket.on('voice:audio', ({ from, voiceId, data }) => {
    frames.push({ from, voiceId, length: data.byteLength, first: new Uint8Array(data)[0] })
  })
  return { peers, frames }
}

function audioFrame(voiceId: string, value = 42) {
  return { voiceId, data: new Uint8Array(1280).fill(value).buffer }
}

test('Голос через сервер передаётся только активным парам в комнате с учётом мута', async t => {
  const { host, session, client, join } = await fixture(t)
  const guest = await join()
  const other = await join('Юля')
  const stranger = await client()
  const a = listenVoice(host), b = listenVoice(guest.socket), c = listenVoice(other.socket)
  const outsider = listenVoice(stranger)
  const voice = ok(await host.emitWithAck('voice:join'))
  const aPeer = { from: session.selfId, ...voice }
  const toA = { to: session.selfId, ...voice }
  assert.equal((await stranger.emitWithAck('voice:relay', toA)).ok, false)
  ok(await stranger.emitWithAck('create', { name: 'Чужой' }))
  ok(await stranger.emitWithAck('voice:join'))
  assert.equal((await stranger.emitWithAck('voice:relay', toA)).ok, false)
  assert.equal((await host.emitWithAck('voice:relay', toA)).ok, false)
  assert.equal((await guest.socket.emitWithAck('voice:relay', toA)).ok, false)
  const bVoice = ok(await guest.socket.emitWithAck('voice:join'))
  const cVoice = ok(await other.socket.emitWithAck('voice:join'))
  const bPeer = { from: guest.selfId, ...bVoice }
  const toB = { to: guest.selfId, ...bVoice }
  assert.equal((await host.emitWithAck('voice:relay', { ...toB, ...cVoice })).ok, false)
  ok(await host.emitWithAck('voice:relay', toB))
  ok(await guest.socket.emitWithAck('voice:relay', toA))
  assert.deepEqual(a.peers, [bPeer])
  assert.deepEqual(b.peers, [aPeer])
  host.emit('voice:audio', audioFrame(voice.voiceId, 1)) // muted by default
  ok(await host.emitWithAck('voice:mute', { muted: false }))
  host.emit('voice:audio', audioFrame(bVoice.voiceId, 2))
  host.emit('voice:audio', { ...voice, data: new ArrayBuffer(1279) })
  host.emit('voice:audio', { ...voice, data: new ArrayBuffer(1281) })
  host.emit('voice:audio', { ...voice, data: { byteLength: 1280 } as ArrayBuffer })
  host.emit('voice:audio', audioFrame(voice.voiceId))
  ok(await host.emitWithAck('voice:mute', { muted: true }))
  host.emit('voice:audio', audioFrame(voice.voiceId, 3))
  await host.emitWithAck('clock')
  ok(await guest.socket.emitWithAck('voice:mute', { muted: false }))
  guest.socket.emit('voice:audio', audioFrame(bVoice.voiceId, 7))
  await guest.socket.emitWithAck('clock')
  await host.emitWithAck('clock')
  await other.socket.emitWithAck('clock')
  assert.deepEqual(b.frames, [{ ...aPeer, length: 1280, first: 42 }])
  assert.deepEqual(a.frames, [{ ...bPeer, length: 1280, first: 7 }])
  assert.deepEqual(c, { peers: [], frames: [] })
  ok(await other.socket.emitWithAck('voice:relay', toA))
  ok(await host.emitWithAck('voice:mute', { muted: false }))
  host.emit('voice:audio', audioFrame(voice.voiceId, 8))
  await host.emitWithAck('clock')
  for (const listener of [guest.socket, other.socket, stranger]) await listener.emitWithAck('clock')
  assert.deepEqual(b.frames.slice(1), [{ ...aPeer, length: 1280, first: 8 }])
  assert.deepEqual(c.frames, b.frames.slice(1))
  assert.deepEqual(outsider, { peers: [], frames: [] })
})

test('Смена голосовой сессии, замена сокета и переподключение сбрасывают пары', async t => {
  const { host, session, join } = await fixture(t)
  const guest = await join()
  const voice = ok(await host.emitWithAck('voice:join'))
  const toHost = { to: session.selfId, ...voice }
  const old = ok(await guest.socket.emitWithAck('voice:join'))
  ok(await guest.socket.emitWithAck('voice:relay', toHost))
  ok(await host.emitWithAck('voice:mute', { muted: false }))
  const a = listenVoice(host)
  const b = listenVoice(guest.socket)
  ok(await guest.socket.emitWithAck('voice:leave'))
  const fresh = ok(await guest.socket.emitWithAck('voice:join'))
  assert.notEqual(fresh.voiceId, old.voiceId)
  assert.equal((await host.emitWithAck('voice:relay', { to: guest.selfId, ...old })).ok, false)
  host.emit('voice:audio', audioFrame(voice.voiceId))
  await host.emitWithAck('clock')
  ok(await guest.socket.emitWithAck('voice:relay', toHost))
  assert.deepEqual(b.frames, [])
  ok(await guest.socket.emitWithAck('voice:mute', { muted: false }))
  guest.socket.emit('voice:audio', audioFrame(old.voiceId))
  guest.socket.emit('voice:audio', audioFrame(fresh.voiceId))
  await guest.socket.emitWithAck('clock')
  await host.emitWithAck('clock')
  assert.deepEqual(a.frames, [{ from: guest.selfId, ...fresh, length: 1280, first: 42 }])
  const replacement = await join('Вася', guest.token)
  const c = listenVoice(replacement.socket)
  ok(await replacement.socket.emitWithAck('voice:join'))
  host.emit('voice:audio', audioFrame(voice.voiceId))
  await host.emitWithAck('clock')
  ok(await replacement.socket.emitWithAck('voice:relay', toHost))
  assert.deepEqual(c.frames, [])
  const gone = untilRoom(host, room => !room.members.some(m => m.id === guest.selfId))
  replacement.socket.disconnect()
  await gone
  const back = await join('Вася', guest.token)
  const d = listenVoice(back.socket)
  ok(await back.socket.emitWithAck('voice:join'))
  host.emit('voice:audio', audioFrame(voice.voiceId, 1))
  await host.emitWithAck('clock')
  ok(await back.socket.emitWithAck('voice:relay', toHost))
  host.emit('voice:audio', audioFrame(voice.voiceId, 2))
  await host.emitWithAck('clock')
  await back.socket.emitWithAck('clock')
  assert.deepEqual(d.frames, [{ from: session.selfId, ...voice, length: 1280, first: 2 }])
})

test('Голос работает через HTTP polling, а лишние кадры отбрасываются без обрыва чата', async t => {
  const { host, session, client, roomId } = await fixture(t)
  const guest = await client('polling')
  ok(await guest.emitWithAck('join', { roomId, name: 'Лев' }))
  const a = listenVoice(host), b = listenVoice(guest)
  const voice = ok(await host.emitWithAck('voice:join'))
  const other = ok(await guest.emitWithAck('voice:join'))
  ok(await guest.emitWithAck('voice:relay', { to: session.selfId, ...voice }))
  ok(await host.emitWithAck('voice:mute', { muted: false }))
  ok(await guest.emitWithAck('voice:mute', { muted: false }))
  for (let i = 0; i < 6; i++) host.emit('voice:audio', audioFrame(voice.voiceId, i))
  await host.emitWithAck('clock')
  await guest.emitWithAck('clock')
  assert.equal(b.frames.length, 6)
  // Flush small batches so that this measures the sender limit independently
  // of the listener's backpressure limit.
  for (let batch = 0; batch < 6; batch++) {
    for (let i = 0; i < 8; i++) guest.emit('voice:audio', audioFrame(other.voiceId, i))
    await guest.emitWithAck('clock')
    await host.emitWithAck('clock')
  }
  ok(await guest.emitWithAck('chat', { text: 'Чат работает' }))
  await host.emitWithAck('clock')
  assert.equal(a.frames.length, 40)
})
