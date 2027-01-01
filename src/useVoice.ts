import { useEffect, useRef, useState } from 'react'
import type { Connection, Member, Room, ServerEvents, Signal } from '../shared/protocol'
import { VoiceRelay } from './voiceRelay'
import { voiceActive } from './androidCapture'

type Level = { volume: number; muted: boolean }
type PeerInfo = Level & { speaking: boolean; route: string; ping?: number }
const defaults: Level = { volume: 100, muted: false }
function readFlag(key: string, fallback: boolean) {
  try { return (localStorage.getItem('seans:' + key) ?? String(fallback)) === 'true' }
  catch { return fallback }
}
function saveFlag(key: string, value: boolean) {
  try { localStorage.setItem('seans:' + key, String(value)) } catch { /* Private mode */ }
}
export function preferredMic() {
  try { return localStorage.getItem('seans:input') || '' } catch { return '' }
}
export const microphone = (noiseSuppression: boolean): MediaTrackConstraints => ({
  deviceId: preferredMic() ? {ideal:preferredMic()} : undefined,
  channelCount: 1, echoCancellation: true, noiseSuppression, autoGainControl: true,
})

const initial = {
  joined: false, pending: false, muted: true, connectedCount: 0,
  status: 'Не подключены', error: '', needsGesture: false, viaServer: false, canRelay: false,
  peers: {} as Record<string, PeerInfo>, speaking: false, ptt: false, noise: true,
  noiseSupported: false, noisePending: false, noiseError: '', boost: false,
}
type Peer = {
  id: string
  voiceId: string
  pc?: RTCPeerConnection
  relay: boolean
  requesting: boolean
  audio: HTMLAudioElement
  queue: Promise<void>
  candidates: RTCIceCandidateInit[]
  blocked: boolean
  failed: boolean
  route?: string
  ping?: number
  mixed?: boolean
  timer?: ReturnType<typeof setTimeout>
}

function microphoneError(e: unknown) {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError') return 'Разрешите доступ к микрофону в настройках сайта и войдите снова.'
    if (e.name === 'NotFoundError') return 'Микрофон не найден. Подключите его и попробуйте снова.'
    if (e.name === 'NotReadableError') return 'Микрофон занят или недоступен. Проверьте настройки устройства.'
  }
  return 'Не удалось включить голос. Попробуйте войти ещё раз.'
}

// Signaling and room snapshots arrive on the same ordered socket. Consume them
// together so an offer cannot overtake React's render of a newly joined peer.
class VoiceCall {
  private stream?: MediaStream
  private relay?: VoiceRelay
  private captureError = false
  private peers = new Map<string, Peer>()
  private voiceId?: string
  private latestRoom?: Room
  private pending = false
  private attempt = 0
  private levels = new Map<string, Level>()
  private ptt = readFlag('ptt', false)
  private noise = readFlag('noise', true)
  private noisePending = false
  private noiseError = ''
  private poll?: number
  private serverPing?: number
  iceServers: RTCIceServer[] = []

  constructor(
    private socket: Connection, private roomId: string, private selfId: string,
    private render: (state: typeof initial) => void,
  ) {
    socket.on('room', this.onRoom)
    socket.on('voice:signal', this.onSignal)
    socket.on('voice:relay', this.onRelay)
    socket.on('voice:audio', this.onAudio)
    socket.on('disconnect', this.disconnect)
    socket.on('replaced', this.disconnect)
    window.addEventListener('pagehide', this.leave)
    window.addEventListener('seans:voice-leave', this.leave)
    window.addEventListener('seans:mic', this.toggleMic)
    window.addEventListener('keydown', this.keyDown)
    window.addEventListener('keyup', this.keyUp)
    window.addEventListener('blur', this.release)
    document.addEventListener('visibilitychange', this.release)
    this.render(initial)
  }

  dispose() {
    this.socket.off('room', this.onRoom)
    this.socket.off('voice:signal', this.onSignal)
    this.socket.off('voice:relay', this.onRelay)
    this.socket.off('voice:audio', this.onAudio)
    this.socket.off('disconnect', this.disconnect)
    this.socket.off('replaced', this.disconnect)
    window.removeEventListener('pagehide', this.leave)
    window.removeEventListener('seans:voice-leave', this.leave)
    window.removeEventListener('seans:mic', this.toggleMic)
    window.removeEventListener('keydown', this.keyDown)
    window.removeEventListener('keyup', this.keyUp)
    window.removeEventListener('blur', this.release)
    document.removeEventListener('visibilitychange', this.release)
    this.render = () => {}
    this.leave()
  }

  private update() {
    if (!this.voiceId) return
    const peers = Array.from(this.peers.values())
    const connectedCount = peers.filter(p => p.relay || p.pc?.connectionState === 'connected').length
    const failed = peers.some(p => p.failed)
    const viaServer = peers.some(p => p.relay)
    this.render({
      joined: true, pending: false, muted: !this.stream?.getAudioTracks()[0]?.enabled, connectedCount,
      needsGesture: peers.some(p => p.blocked) || !!this.relay?.blocked,
      speaking: !!this.relay?.speaking(''), ptt: this.ptt, noise: this.noise,
      noiseSupported: !!navigator.mediaDevices.getSupportedConstraints?.().noiseSuppression,
      noisePending: this.noisePending, noiseError: this.noiseError, boost: !!this.relay,
      peers: Object.fromEntries(peers.map(p => [p.id, {
        ...(this.levels.get(p.id) ?? defaults), speaking: !!this.relay?.speaking(p.id),
        route: p.relay ? 'Через узел комнаты' : p.route ?? (p.pc?.connectionState === 'connected' ? 'WebRTC' : 'Подключение…'),
        ping: p.relay ? this.serverPing : p.ping,
      }])),
      viaServer, canRelay: !!this.relay && peers.some(p => !p.relay && !p.requesting),
      status: failed ? 'Проблемы со связью' : connectedCount < peers.length ? 'Соединяемся…'
        : connectedCount ? 'На связи · ' + (connectedCount + 1) + '/6' : 'Вы в голосе',
      error: this.captureError ? 'Не удалось передать микрофон через узел комнаты. Войдите в голос снова.'
        : failed ? 'Нет связи с одним или несколькими участниками. Попробуйте войти в голос снова.' : '',
    })
  }

  async join() {
    if (this.pending || this.voiceId || !this.socket.connected) return
    if (!window.isSecureContext) return this.stop('Для голоса откройте сайт по HTTPS или на localhost.')
    if (!navigator.mediaDevices?.getUserMedia) {
      return this.stop('Голосовая связь недоступна в этом браузере.')
    }
    const attempt = ++this.attempt
    // Unlock the playback context during the real join gesture, including on iOS.
    try { this.relay = new VoiceRelay(() => this.update()) } catch { /* direct WebRTC still works */ }
    this.pending = true
    this.render({ ...initial, pending: true, status: 'Доступ к микрофону…' })
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: microphone(this.noise), video: false,
      })
      if (attempt !== this.attempt) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      this.stream = stream
      const mic = stream.getAudioTracks()[0]
      mic.enabled = false
      voiceActive(true)
      if ('contentHint' in mic) mic.contentHint = 'speech'
      this.relay?.attach('', stream)
      mic.onended = () => this.stop('Микрофон отключён. Проверьте устройство и войдите в голос снова.')
      this.render({ ...initial, pending: true, status: 'Подключаемся…' })
      this.socket.timeout(8000).emit('voice:join', (error, result) => {
        if (attempt !== this.attempt) return
        if (error) return this.stop('Нет ответа от узла комнаты. Войдите в голос снова.')
        if (!result.ok) return this.stop(result.error, false)
        if (!this.latestRoom) return this.stop('Не удалось получить список участников.')
        // The room is sent before the ack. Match its voiceId to this particular
        // request, so a late snapshot after "leave, rejoin" cannot start a call.
        this.voiceId = result.data.voiceId
        this.pending = false
        this.poll = window.setInterval(() => this.stats(), 4000)
        this.onRoom(this.latestRoom)
      })
    } catch (e) {
      if (attempt === this.attempt) this.stop(microphoneError(e))
    }
  }

  private keyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.isComposing || !this.voiceId || event.altKey || event.metaKey) return
    if (event.ctrlKey && event.shiftKey && event.code === 'KeyM') {
      event.preventDefault()
      this.toggleMic()
    }
    if (!this.ptt || event.code !== 'KeyV' || event.ctrlKey || event.shiftKey ||
      (event.target instanceof HTMLElement && (event.target.isContentEditable ||
      event.target.closest('input, textarea, select, dialog')))) return
    event.preventDefault()
    this.hold(true)
  }
  private keyUp = (event: KeyboardEvent) => {
    if (event.code === 'KeyV') this.release()
  }
  private release = () => this.hold(false)

  hold(enabled: boolean) {
    if (this.ptt) void this.setMic(enabled)
  }
  setPtt(enabled: boolean) {
    this.ptt = enabled
    saveFlag('ptt', enabled)
    void this.setMic(false)
    this.update()
  }
  async setNoise(enabled: boolean) {
    const mic = this.stream?.getAudioTracks()[0]
    if (!mic || this.noisePending) return
    this.noisePending = true
    this.noiseError = ''
    this.update()
    try {
      await mic.applyConstraints(microphone(enabled))
      if (this.stream?.getAudioTracks()[0] !== mic) return
      const actual = mic.getSettings().noiseSuppression
      if (actual !== undefined && actual !== enabled) throw Error()
      this.noise = enabled
      saveFlag('noise', enabled)
    } catch {
      if (this.stream?.getAudioTracks()[0] === mic) this.noiseError = 'Устройство не смогло изменить шумоподавление.'
    } finally {
      if (this.stream?.getAudioTracks()[0] === mic) { this.noisePending = false; this.update() }
    }
  }

  toggleMic = () => {
    if (!this.ptt) void this.setMic(!this.stream?.getAudioTracks()[0]?.enabled)
  }
  private async setMic(enabled: boolean) {
    const mic = this.stream?.getAudioTracks()[0]
    if (!this.voiceId || !mic || !this.socket.connected || mic.enabled === enabled) return
    mic.enabled = enabled
    this.relay?.resume()
    this.syncMic()
    this.update()
    try {
      const result = await this.socket.timeout(5000).emitWithAck('voice:mute', { muted: !mic.enabled })
      if (this.stream?.getAudioTracks()[0] === mic && !result.ok) this.stop(result.error)
    } catch {
      if (this.stream?.getAudioTracks()[0] === mic) this.stop('Нет ответа от узла комнаты. Войдите в голос снова.')
    }
  }

  private stop(error = '', notify = true) {
    ++this.attempt
    clearInterval(this.poll)
    this.serverPing = undefined
    this.noisePending = false
    this.noiseError = ''
    this.relay?.close()
    this.relay = undefined
    this.captureError = false
    if (notify && this.stream && this.socket.connected) this.socket.timeout(5000).emit('voice:leave', () => {})
    this.stream?.getTracks().forEach(track => {
      track.onended = null
      track.stop()
    })
    if (this.stream) voiceActive(false)
    this.stream = undefined
    this.voiceId = undefined
    this.latestRoom = undefined
    this.pending = false
    for (const peer of this.peers.values()) this.removePeer(peer)
    this.render({ ...initial, error })
  }

  leave = () => this.stop()
  disconnect = () => {
    if (this.pending || this.voiceId) this.stop('Связь прервалась. Войдите в голос снова.', false)
  }

  private onRoom = (room: Room) => {
    if (!this.stream || room.id !== this.roomId) return
    this.latestRoom = room
    if (!this.voiceId) return
    if (room.members.find(m => m.id === this.selfId)?.voiceId !== this.voiceId) {
      return this.stop('Вы отключены от голоса.', false)
    }
    for (const p of this.peers.values()) {
      const member = room.members.find(m => m.id === p.id && m.voiceId === p.voiceId)
      if (!member) this.removePeer(p)
      else if (member.muted) this.relay?.silence(p.id)
    }
    for (const id of this.levels.keys()) if (!room.members.some(member => member.id === id)) this.levels.delete(id)
    try {
      for (const member of room.members) {
        if (member.id !== this.selfId && member.voiceId && !this.peers.has(member.id)) this.addPeer(member)
      }
      if (![...this.peers.values()].some(p => p.relay)) this.relay?.mute()
      this.update()
    } catch {
      this.stop('Не удалось открыть голосовое соединение. Проверьте настройки WebRTC.')
    }
  }

  private applyLevel(p: Peer) {
    const level = this.levels.get(p.id) ?? defaults
    const gain = level.muted ? 0 : level.volume / 100
    // Keep WebRTC's native playout (including echo cancellation) for ordinary
    // levels. On phones that ignore element volume, and above 100%, use Web Audio.
    const volume = Math.min(gain, 1)
    if (p.audio.volume !== volume) {
      try { p.audio.volume = volume } catch { /* System volume only */ }
    }
    const mix = p.relay || (p.mixed && (gain > 1 || Math.abs(p.audio.volume - volume) > .001))
    p.audio.muted = !!mix || !gain
    if (p.mixed || p.relay) this.relay?.setLevel(p.id, mix ? gain : 0)
  }

  setLevel(id: string, change: Partial<Level>) {
    const peer = this.peers.get(id)
    if (!peer) return
    this.levels.set(id, { ...(this.levels.get(id) ?? defaults), ...change })
    this.applyLevel(peer)
    this.update()
  }

  private serverStats() {
    const sent = performance.now(), voiceId = this.voiceId
    this.socket.timeout(3500).emit('clock', error => {
      if (voiceId !== this.voiceId) return
      this.serverPing = error ? undefined : Math.round(performance.now() - sent)
      this.update()
    })
  }

  private stats() {
    const peers = [...this.peers.values()]
    if (peers.some(p => p.relay)) this.serverStats()
    for (const p of peers) {
      const pc = p.pc
      if (pc?.connectionState !== 'connected') continue
      void pc.getStats().then(report => {
        if (pc !== p.pc) return
        report.forEach(pair => {
          if (pair.type !== 'candidate-pair' || pair.state !== 'succeeded' || !pair.nominated) return
          p.route = [pair.localCandidateId, pair.remoteCandidateId].some(id =>
            report.get(id)?.candidateType === 'relay') ? 'Через TURN' : 'Напрямую'
          p.ping = Number.isFinite(pair.currentRoundTripTime) ? Math.round(pair.currentRoundTripTime * 1000) : undefined
        })
        this.update()
      }).catch(() => { /* Some browsers do not expose ICE statistics. */ })
    }
  }

  private removePeer(p: Peer) {
    this.peers.delete(p.id)
    this.closeDirect(p)
    p.audio.remove()
  }

  private closeDirect(p: Peer) {
    clearTimeout(p.timer)
    this.relay?.remove(p.id)
    if (p.pc) {
      p.pc.ontrack = p.pc.onicecandidate = p.pc.onconnectionstatechange = null
      p.pc.close()
      p.pc = undefined
    }
    p.audio.pause()
    p.audio.srcObject = null
    p.blocked = false
  }

  private syncMic() {
    const stream = this.stream
    const relay = this.relay
    if (!relay) return
    if (!stream?.getAudioTracks()[0]?.enabled || ![...this.peers.values()].some(p => p.relay)) {
      relay.mute()
      return
    }
    this.captureError = false
    void relay.capture(stream, data => {
      if (!this.socket.connected || !this.voiceId || this.relay !== relay ||
          (this.socket.io?.engine?.writeBuffer?.length ?? 0) > 10) return
      this.socket.emit('voice:audio', { voiceId: this.voiceId, data })
    }).catch(() => {
      if (this.relay === relay) { this.captureError = true; this.update() }
    })
  }

  private onAudio: ServerEvents['voice:audio'] = ({ from, voiceId, data }) => {
    const p = this.peers.get(from)
    if (p?.relay && p.voiceId === voiceId) this.relay?.play(from, data)
  }

  private onRelay: ServerEvents['voice:relay'] = ({ from, voiceId }) => {
    const p = this.peers.get(from)
    if (!p || p.voiceId !== voiceId || p.relay) return
    p.requesting = false
    this.closeDirect(p)
    p.relay = !!this.relay
    this.applyLevel(p)
    this.serverStats()
    p.failed = !p.relay
    this.syncMic()
    this.update()
  }

  private requestRelay(p: Peer) {
    if (this.peers.get(p.id) !== p || p.relay || p.requesting || !this.voiceId) return
    if (!this.relay) { p.failed = true; this.update(); return }
    p.requesting = true
    clearTimeout(p.timer)
    this.socket.timeout(6000).emit('voice:relay', { to: p.id, voiceId: p.voiceId }, (error, result) => {
      if (this.peers.get(p.id) !== p || p.relay) return
      p.requesting = false
      if (error || !result.ok) { p.failed = true; this.update() }
    })
    this.update()
  }

  useRelay() {
    this.relay?.resume()
    for (const p of this.peers.values()) this.requestRelay(p)
  }

  private addPeer(member: Member) {
    const audio = new Audio()
    audio.hidden = true
    document.body.append(audio)
    const p: Peer = {
      id: member.id, voiceId: member.voiceId!, audio, relay: false, requesting: false,
      candidates: [], queue: Promise.resolve(), failed: false, blocked: false,
    }
    this.peers.set(p.id, p)
    try { this.startDirect(p) } catch { this.requestRelay(p) }
  }

  private startDirect(p: Peer) {
    const pc = p.pc = new RTCPeerConnection({ iceServers: this.iceServers })
    const watch = () => {
      clearTimeout(p.timer)
      if (pc.connectionState === 'failed') return this.requestRelay(p)
      if (pc.connectionState !== 'connected') p.timer = setTimeout(() => this.requestRelay(p), 5500)
      this.update()
    }
    pc.onconnectionstatechange = watch
    watch()
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(p, { candidate: candidate.toJSON() })
    }
    pc.ontrack = ({ track, receiver }) => {
      if (track.kind !== 'audio') return
      try { if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 30 } catch { /* Browser default */ }
      const stream = new MediaStream([track])
      p.audio.srcObject = stream
      // Keep the element playing even when the mixer handles amplification.
      if (this.relay) {
        try { this.relay.attach(p.id, stream); p.mixed = true } catch { /* Element fallback */ }
      }
      this.applyLevel(p)
      void this.play(p)
    }
    pc.addTrack(this.stream!.getAudioTracks()[0], this.stream!)
    // Peers have immutable IDs. Only the lower ID makes an offer, avoiding glare.
    if (this.selfId < p.id) this.enqueue(p, () => this.describe(p))
  }

  private async play(p: Peer) {
    try {
      await p.audio.play()
      p.blocked = false
    } catch {
      p.blocked = !p.relay
    }
    if (this.peers.get(p.id) === p) this.update()
  }

  resumeAudio() {
    this.relay?.resume()
    for (const p of this.peers.values()) if (p.blocked) void this.play(p)
  }

  private send(p: Peer, data: Signal) {
    if (this.socket.connected && this.peers.get(p.id) === p && p.pc) {
      this.socket.emit('voice:signal', { to: p.id, voiceId: p.voiceId, data })
    }
  }

  private async describe(p: Peer) {
    const pc = p.pc
    if (!pc) return
    await pc.setLocalDescription()
    if (pc.localDescription) this.send(p, { description: pc.localDescription.toJSON() })
  }

  private enqueue(p: Peer, task: () => Promise<void>) {
    p.queue = p.queue.then(() => {
      if (this.peers.get(p.id) === p && p.pc) return task()
    }).catch(() => this.requestRelay(p))
  }

  private onSignal: ServerEvents['voice:signal'] = ({ from, voiceId, data }) => {
    const p = this.peers.get(from)
    if (!p || p.voiceId !== voiceId) return
    this.enqueue(p, async () => {
      const { pc, candidates } = p
      if (!pc) return
      if ('candidate' in data) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate)
        else if (candidates.length < 128) candidates.push(data.candidate)
        return
      }
      const expected = this.selfId < p.id ? 'answer' : 'offer'
      if (data.description.type !== expected) return
      await pc.setRemoteDescription(data.description)
      if (expected === 'offer') await this.describe(p)
      for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate)
    })
  }
}

export function useVoice(socket: Connection, room: Room, selfId: string, connected: boolean, iceServers: RTCIceServer[]) {
  const [state, setState] = useState(initial)
  const call = useRef<VoiceCall | null>(null)
  useEffect(() => {
    const instance = new VoiceCall(socket, room.id, selfId, setState)
    call.current = instance
    return () => { call.current = null; instance.dispose() }
  }, [socket, room.id, selfId])
  useEffect(() => {
    if (call.current) call.current.iceServers = iceServers
    if (!connected) call.current?.disconnect()
  }, [connected, iceServers, socket, room.id, selfId])
  return {
    ...state,
    join: () => { if (connected) void call.current?.join() },
    leave: () => call.current?.leave(),
    toggleMic: () => void call.current?.toggleMic(),
    hold: (enabled: boolean) => call.current?.hold(enabled),
    setPtt: (enabled: boolean) => call.current?.setPtt(enabled),
    setNoise: (enabled: boolean) => void call.current?.setNoise(enabled),
    setLevel: (id: string, change: Partial<Level>) => call.current?.setLevel(id, change),
    resumeAudio: () => call.current?.resumeAudio(),
    useRelay: () => call.current?.useRelay(),
  }
}
export type Voice = ReturnType<typeof useVoice>
