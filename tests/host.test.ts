import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHost, type HostPeer } from '../shared/host.ts'
import { issueIdentity, signHost, verifyHost } from '../shared/identity.ts'
import { deserialize, serialize, type LibraryStore } from '../shared/rooms.ts'
import type { ClientEvents, ServerEvents, Session, Result } from '../shared/protocol.ts'

class Endpoint implements HostPeer {
  connected = true
  bufferedAmount = 0
  local: boolean
  private handlers = new Map<string, ClientEvents[keyof ClientEvents] | (() => void)>()
  delivered: {event: keyof ServerEvents; value: unknown}[] = []

  constructor(host: ReturnType<typeof createHost>, local: boolean) {
    this.local = local
    host.connect(this)
  }
  on(name: keyof ClientEvents | 'disconnect', fn: ClientEvents[keyof ClientEvents] | (() => void)) {
    this.handlers.set(name, fn)
  }
  emit<E extends keyof ServerEvents>(event: E, ...args: Parameters<ServerEvents[E]>) {
    this.delivered.push({event, value: structuredClone(args[0])})
  }
  disconnect() {
    this.connected = false
    const handler = this.handlers.get('disconnect') as () => void
    handler()
  }
  async send<T = void>(event: keyof ClientEvents, input: unknown) {
    const fn = this.handlers.get(event)
    assert(fn)
    let result: Result<T> | undefined
    await Reflect.apply(fn, null, [input, (reply: Result<T>) => { result = structuredClone(reply) }])
    assert(result)
    return result as Result<T>
  }
}

function ok<T>(result: Result<T>): T {
  if (!result.ok) assert.fail(result.error)
  return result.data
}

test('Подтверждение подлинности привязано к приглашению и конкретному каналу', async () => {
  const owner = await issueIdentity()
  const stranger = await issueIdentity()
  const proof = await signHost(owner.recoveryKey, 'channel-1')
  assert(await verifyHost(owner.id, 'channel-1', proof))
  assert(!await verifyHost(owner.id, 'channel-2', proof))
  assert(!await verifyHost(stranger.id, 'channel-1', proof))
  assert(!await verifyHost(owner.id, 'channel-1', {...proof, signature:'invalid'}))
})

for (const persistent of [false,true]) {
  test('P2P, ' + (persistent ? 'постоянная' : 'временная') + ' комната открывается заново только на устройстве создателя', async t => {
    const storage = new Map<string, string>()
    const store: LibraryStore = {
      save: room => storage.set(room.id, serialize(room)),
      load: id => { const raw = storage.get(id); return raw ? deserialize(raw) : undefined },
    }
    const first = createHost({store})
    t.after(first.close)
    const owner = new Endpoint(first, true)
    const remote = new Endpoint(first, false)
    const password = 'только-свои'
    const input = {name:'Лена', title:'Вечер', persistent, password}
    assert(!(await remote.send('create', input)).ok)
    const session = ok(await owner.send<Session>('create', input))
    const {recoveryKey, room:{id:roomId}} = session
    assert(recoveryKey)
    const reopen = {name:input.name, roomId, recoveryKey}
    assert(!(await remote.send('restore', {...reopen, player:session.room.player, queue:[], waitForAll:false})).ok)
    assert(!(await remote.send('reopen', reopen)).ok)
    ok(await owner.send('queue:add', {url:'https://example.org/episode-2.mp4'}))
    const guest = ok(await remote.send<Session>('join', {name:'Гость', roomId, password}))
    assert.equal(guest.recoveryKey, undefined)
    assert(!JSON.stringify(remote.delivered).includes(recoveryKey))
    assert(!storage.get(roomId)?.includes(password))
    first.close()

    const second = createHost({store})
    t.after(second.close)
    const late = new Endpoint(second, false)
    assert(!(await late.send('join', {name:'Зритель', roomId, password})).ok)
    const fresh = new Endpoint(second, true)
    assert(!(await fresh.send('reopen', {...reopen, recoveryKey:(await issueIdentity()).recoveryKey})).ok)
    const back = ok(await fresh.send<Session>('reopen', reopen))
    assert.equal(back.room.id, roomId)
    assert.equal(back.room.persistent, persistent)
    assert.equal(back.room.hostId, back.selfId)
    assert.equal(back.room.queue[0].name, 'episode-2.mp4')
    assert(back.room.protected)
    assert(!(await late.send('join', {name:'Зритель', roomId})).ok)
    ok(await late.send('join', {name:'Зритель', roomId, password}))
  })
}
