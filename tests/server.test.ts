import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { io as connect } from 'socket.io-client'
import { createWatchServer } from '../server/server.ts'
import type { Connection, Result, Room, Session } from '../shared/protocol.ts'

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

  const client = async () => {
    const socket: Connection = connect('http://127.0.0.1:' + address.port, {
      forceNew: true, transports: ['websocket'], reconnection: false, ackTimeout: 2000,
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
