import { encode, decode } from '@msgpack/msgpack'
import { joinRoom, type Room as Mesh } from 'trystero'
import { createHost, type HostPeer } from '../shared/host'
import { randomToken, signHost, verifyHost, type HostProof } from '../shared/identity'
import type { Connection, Session } from '../shared/protocol'
import { ownerKey } from './library'
import { invitation } from './routes'

const iceServers: RTCIceServer[] = [{urls:['stun:stun.l.google.com:19302','stun:stun.cloudflare.com:3478']}]
export const relays = ['wss://relay.nostr.com','wss://relay.primal.net','wss://relay.angor.io']
const maxPacket = 5 * 1024 * 1024
type Handler = (...args: any[]) => void
type Packet = [string, number, unknown[]]
type Send = (packet: Packet) => void

// Symmetric request/acknowledgement channel for the room protocol. Lifecycle
// events are local. Never dispatch a transport event chosen by a remote peer.
class Endpoint {
  private listeners = new Map<string, Set<Handler>>()
  private pending = new Map<number, (error: Error | null, value?: unknown) => void>()
  private seq = 0
  connected = false
  bufferedAmount = 0
  send?: Send
  constructor(public readonly local: boolean, private readonly client: boolean) {}
  on(name: string, handler: Handler) {
    const handlers = this.listeners.get(name) ?? new Set()
    handlers.add(handler)
    this.listeners.set(name,handlers)
    return this
  }
  off(name: string, handler: Handler) {
    this.listeners.get(name)?.delete(handler)
    return this
  }
  once(name: string, handler: Handler) {
    const run = (...args: unknown[]) => { this.off(name, run); handler(...args) }
    return this.on(name, run)
  }
  removeAllListeners() { this.listeners.clear(); return this }
  protected fire(name: string, ...args: unknown[]) {
    this.listeners.get(name)?.forEach(cb => cb(...args))
  }
  receive(packet: Packet) {
    if (!this.connected || !Array.isArray(packet)) return
    const [name, id, args] = packet
    if (typeof name !== 'string' || !Number.isSafeInteger(id) || !Array.isArray(args) || args.length > 1) return
    if (name === '$') { this.pending.get(id)?.(null,args[0]); return }
    if (['connect','disconnect','connect_error'].includes(name)) return
    if (!this.client && !this.local && ['create','restore','reopen'].includes(name)) return
    if (id > 0) {
      let sent = false
      args.push((result:unknown) => {
        if (!sent && this.connected) this.send?.(['$',id,[result]])
        sent = true
      })
    }
    this.fire(name, ...args)
  }
  private dispatch(name: string, args: unknown[], timeout?: number) {
    const callback = typeof args.at(-1) === 'function' ? args.pop() as Handler : undefined
    let id = 0
    if (callback) {
      id = ++this.seq
      const timer = window.setTimeout(() => this.pending.get(id)?.(Error('Timeout')),timeout ?? 12000)
      this.pending.set(id, (err,value) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (timeout !== undefined) callback(err,value)
        else if (!err) callback(value)
      })
    }
    if (!this.connected || !this.send) this.pending.get(id)?.(Error('Disconnected'))
    else this.send([name,id,args])
    return this
  }
  emit(name:string,...args:unknown[]) { return this.dispatch(name,args) }
  timeout(ms:number) {
    return {
      emit:(name:string,...args:unknown[]) => this.dispatch(name,args,ms),
      emitWithAck:(name:string,...args:unknown[]) => new Promise((resolve,reject) => {
        this.dispatch(name,[...args,(err:Error|null,value:unknown) => err ? reject(err) : resolve(value)],ms)
      }),
    }
  }
  disconnect() {
    if (!this.connected) return this
    this.connected = false
    this.send = undefined
    this.pending.forEach(cb=>cb(Error('Disconnected')))
    this.fire('disconnect')
    return this
  }
}

function encodePacket([event,id,args]: Packet) {
  const payload = args[0] as {data?:unknown} | undefined
  // MessagePack encodes typed arrays as binary. Avoid base64 for media.
  const wire = payload?.data instanceof ArrayBuffer
    ? [{...payload,data:new Uint8Array(payload.data)}] : args
  return encode([event,id,wire],{ignoreUndefined:true})
}
function decodePacket(bytes:Uint8Array) {
  const packet = decode(bytes, { maxArrayLength:2048, maxMapLength:256, maxStrLength:maxPacket, maxBinLength:1024*1024 }) as Packet
  const input = packet?.[2]?.[0] as {data?:unknown} | undefined
  if (input?.data instanceof Uint8Array) input.data = input.data.slice().buffer
  return packet
}

// Bind the room identity to this particular DTLS channel before a guest sends
// a password, a reconnection ticket or any other session data.
function channelId(mesh:Mesh, peerId:string, hosting:boolean) {
  const pc = mesh.getPeers()[peerId]?.connection
  const local = pc?.localDescription?.sdp.match(/^a=fingerprint:sha-256 (.+)/m)?.[1]
  const remote = pc?.remoteDescription?.sdp.match(/^a=fingerprint:sha-256 (.+)/m)?.[1]
  if (!local || !remote) return
  return (hosting ? [local,remote] : [remote,local]).join('/')
}

class DirectClient extends Endpoint {
  id = ''
  active = false
  private mesh?: Mesh
  private serving?: ReturnType<typeof createHost>
  private peers = new Map<string,Endpoint>()
  private upstream?: string
  private release?: () => void
  private roomLock?: string
  // A second tab cannot run a stale copy of the same persistent room.
  async claim(id: string) {
    if (!navigator.locks || this.roomLock === id) return
    await new Promise<void>((resolve,reject) => {
      void navigator.locks.request('seans:' + id, {ifAvailable:true}, lock => {
        if (!lock) { reject(Error('Комната уже открыта. Вернитесь в первую вкладку.')); return }
        this.roomLock = id
        resolve()
        return new Promise<void>(unlock => { this.release = unlock })
      }).catch(reject)
    })
  }
  private key = ownerKey(invitation)
  constructor() { super(!invitation || !!ownerKey(invitation), true) }
  get io() {
    return { engine: {transport:{name:'WebRTC',ws:{bufferedAmount:this.bufferedAmount}},
      writeBuffer:{length:Math.ceil(this.bufferedAmount/16384)}} }
  }
  private ready(send:Send) {
    this.send = send
    this.connected = true
    this.id = randomToken(12)
    queueMicrotask(() => { if(this.connected) this.fire('connect') })
  }
  connect() {
    if (this.active) return this
    this.active = true
    if (this.local) {
      this.serving = createHost({iceServers})
      const peer = new Endpoint(true,false)
      this.peers.set('self',peer)
      peer.connected = true
      peer.send = packet => {
        const copy = structuredClone(packet)
        queueMicrotask(()=>this.receive(copy))
      }
      this.serving.connect(peer as HostPeer)
      this.ready(packet=>{
        const copy = structuredClone(packet)
        queueMicrotask(()=>peer.receive(copy))
      })
    } else if (invitation) this.discover(invitation)
    return this
  }
  publish(session:Session) {
    if (!this.local || this.mesh) return
    this.key = session.recoveryKey || this.key
    if (!this.key) throw Error('Нет ключа комнаты.')
    this.discover(session.room.id)
  }
  private discover(roomId:string) {
    const mesh = this.mesh = joinRoom({
      appId:'seans.direct.v2', password:roomId, identity:'none', maxUsers:16,
      relayConfig:{urls:relays, redundancy:relays.length, warnOnRelayFailure:false},
      rtcConfig:{iceServers}, maxReceiveBytes:maxPacket,
    }, roomId)
    const wire = mesh.makeAction<Uint8Array>('room')
    const hello = mesh.makeAction<string>('hello')
    const proof = mesh.makeAction<HostProof>('proof')
    const nonces = new Map<string,string>()
    const sendTo = (endpoint:Endpoint, target:string) => {
      let ordered = Promise.resolve()
      return (packet:Packet) => {
        const bytes = encodePacket(packet)
        if (bytes.byteLength > maxPacket || endpoint.bufferedAmount > maxPacket * 2) return
        endpoint.bufferedAmount += bytes.byteLength
        const deliver = () => wire.send(bytes,{target}).catch(()=>{}).finally(()=>{endpoint.bufferedAmount-=bytes.byteLength})
        if (['room','message','$','chat'].includes(packet[0])) ordered = ordered.then(deliver)
        else void deliver()
      }
    }
    // A peer may announce itself before its remote action handlers are
    // ready. Retry the same challenge until verified or disconnected.
    const challenge = (peerId:string, nonce:string, retries=3) => {
      if (this.connected || this.mesh!==mesh || nonces.get(peerId)!==nonce) return
      void hello.send(nonce,{target:peerId}).catch(()=>{})
      if (retries) setTimeout(()=>challenge(peerId,nonce,retries-1), 2400)
    }
    mesh.onPeerJoin(({peerId}) => {
      if (this.local || this.connected || this.mesh !== mesh) return
      const nonce = randomToken(24)
      nonces.set(peerId,nonce)
      challenge(peerId,nonce)
    })
    const lastProof = new Map<string,number>()
    hello.onMessage(async (nonce,{peerId}) => {
      if (!this.serving || !this.key || this.mesh!==mesh || typeof nonce!=='string' || !/^[\w-]{32}$/.test(nonce)) return
      const channel = channelId(mesh,peerId,true)
      if (!channel) return
      const now = performance.now()
      if (now - (lastProof.get(peerId) ?? -Infinity) < 1000) return
      lastProof.set(peerId, now)
      const signature = await signHost(this.key,nonce + '/' + channel)
      if (!this.serving || this.mesh!==mesh || !mesh.getPeers()[peerId]) return
      if (!this.peers.get(peerId)?.connected) {
        const peer = new Endpoint(false,false)
        peer.send = sendTo(peer,peerId)
        peer.connected = true
        this.peers.set(peerId,peer)
        this.serving.connect(peer as HostPeer)
      }
      void proof.send(signature,{target:peerId}).catch(()=>{})
    })
    proof.onMessage(async (signature,{peerId}) => {
      const nonce = nonces.get(peerId)
      const channel = channelId(mesh,peerId,false)
      if (this.local || !nonce || !channel || this.connected) return
      if (!await verifyHost(roomId,nonce + '/' + channel,signature)) return
      if (this.connected || this.mesh!==mesh || nonces.get(peerId)!==nonce || !mesh.getPeers()[peerId]) return
      this.upstream = peerId
      this.ready(sendTo(this,peerId))
    })
    wire.onReceive(({peerId,byteLength})=>this.local
      ? this.peers.has(peerId) && byteLength < 1024*1024 : peerId===this.upstream && byteLength<=maxPacket)
    wire.onMessage((bytes,{peerId})=>{
      if (this.mesh !== mesh) return
      const endpoint = this.local ? this.peers.get(peerId) : peerId === this.upstream ? this : undefined
      if (!endpoint || !(bytes instanceof Uint8Array)) return
      try { endpoint.receive(decodePacket(bytes)) } catch { /* Discard malformed input. */ }
    })
    mesh.onPeerLeave(({peerId})=>{
      if (this.mesh !== mesh) return
      nonces.delete(peerId)
      lastProof.delete(peerId)
      this.peers.get(peerId)?.disconnect()
      this.peers.delete(peerId)
      if (this.upstream===peerId) {
        this.upstream=undefined
        super.disconnect()
      }
    })
    void mesh.ready.catch(()=>{if (this.mesh===mesh) this.disconnect()})
  }
  override disconnect() {
    this.release?.()
    this.release=undefined
    this.roomLock=undefined
    this.active=false
    this.upstream=undefined
    const mesh=this.mesh
    this.mesh=undefined
    this.peers.forEach(peer=>peer.disconnect())
    this.peers.clear()
    this.serving?.close()
    this.serving=undefined
    void mesh?.leave().catch(()=>{})
    return super.disconnect()
  }
}

export const directClient = new DirectClient()
export const directSocket = directClient as unknown as Connection
