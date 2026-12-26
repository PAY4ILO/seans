import { useEffect, useRef, useState } from 'react'
import type { Connection, Member, Room, ServerEvents, Signal } from '../shared/protocol'

const initial = {
  joined: false, pending: false, muted: true, connectedCount: 0,
  status: 'Не подключены', error: '', needsGesture: false,
}
type Peer = {
  id: string
  voiceId: string
  pc: RTCPeerConnection
  audio: HTMLAudioElement
  queue: Promise<void>
  candidates: RTCIceCandidateInit[]
  blocked: boolean
  failed: boolean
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
  private peers = new Map<string, Peer>()
  private voiceId?: string
  private latestRoom?: Room
  private pending = false
  private attempt = 0
  iceServers: RTCIceServer[] = []

  constructor(
    private socket: Connection, private roomId: string, private selfId: string,
    private render: (state: typeof initial) => void,
  ) {
    socket.on('room', this.onRoom)
    socket.on('voice:signal', this.onSignal)
    socket.on('disconnect', this.disconnect)
    socket.on('replaced', this.disconnect)
    window.addEventListener('pagehide', this.leave)
    this.render(initial)
  }

  dispose() {
    this.socket.off('room', this.onRoom)
    this.socket.off('voice:signal', this.onSignal)
    this.socket.off('disconnect', this.disconnect)
    this.socket.off('replaced', this.disconnect)
    window.removeEventListener('pagehide', this.leave)
    this.render = () => {}
    this.leave()
  }

  private update() {
    if (!this.voiceId) return
    const peers = Array.from(this.peers.values())
    const connectedCount = peers.filter(p => p.pc.connectionState === 'connected').length
    const failed = peers.some(p => p.failed)
    this.render({
      joined: true, pending: false, muted: !this.stream?.getAudioTracks()[0]?.enabled, connectedCount,
      needsGesture: peers.some(p => p.blocked),
      status: failed ? 'Проблемы со связью' : connectedCount < peers.length ? 'Соединяемся…'
        : connectedCount ? 'На связи · ' + (connectedCount + 1) + '/6' : 'Вы в голосе',
      error: failed ? 'Нет связи с одним или несколькими участниками. Попробуйте войти в голос снова.' : '',
    })
  }

  async join() {
    if (this.pending || this.voiceId || !this.socket.connected) return
    if (!window.isSecureContext) return this.stop('Для голоса откройте сайт по HTTPS или на localhost.')
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      return this.stop('Голосовая связь недоступна в этом браузере.')
    }
    const attempt = ++this.attempt
    this.pending = true
    this.render({ ...initial, pending: true, status: 'Доступ к микрофону…' })
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true }, video: false,
      })
      if (attempt !== this.attempt) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      this.stream = stream
      const mic = stream.getAudioTracks()[0]
      mic.enabled = false
      mic.onended = () => this.stop('Микрофон отключён. Проверьте устройство и войдите в голос снова.')
      this.render({ ...initial, pending: true, status: 'Подключаемся…' })
      this.socket.timeout(8000).emit('voice:join', (error, result) => {
        if (attempt !== this.attempt) return
        if (error) return this.stop('Нет ответа от сервера. Войдите в голос снова.')
        if (!result.ok) return this.stop(result.error, false)
        if (!this.latestRoom) return this.stop('Не удалось получить список участников.')
        // The room is sent before the ack. Match its voiceId to this particular
        // request, so a late snapshot after "leave, rejoin" cannot start a call.
        this.voiceId = result.data.voiceId
        this.pending = false
        this.onRoom(this.latestRoom)
      })
    } catch (e) {
      if (attempt === this.attempt) this.stop(microphoneError(e))
    }
  }

  async toggleMic() {
    const mic = this.stream?.getAudioTracks()[0]
    if (!this.voiceId || !mic || !this.socket.connected) return
    mic.enabled = !mic.enabled
    this.update()
    try {
      const result = await this.socket.timeout(5000).emitWithAck('voice:mute', { muted: !mic.enabled })
      if (this.stream?.getAudioTracks()[0] === mic && !result.ok) this.stop(result.error)
    } catch {
      if (this.stream?.getAudioTracks()[0] === mic) this.stop('Нет ответа от сервера. Войдите в голос снова.')
    }
  }

  private stop(error = '', notify = true) {
    ++this.attempt
    if (notify && this.stream && this.socket.connected) this.socket.timeout(5000).emit('voice:leave', () => {})
    this.stream?.getTracks().forEach(track => {
      track.onended = null
      track.stop()
    })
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
      if (!room.members.some(m => m.id === p.id && m.voiceId === p.voiceId)) this.removePeer(p)
    }
    try {
      for (const member of room.members) {
        if (member.id !== this.selfId && member.voiceId && !this.peers.has(member.id)) this.addPeer(member)
      }
      this.update()
    } catch {
      this.stop('Не удалось открыть голосовое соединение. Проверьте настройки WebRTC.')
    }
  }

  private removePeer(p: Peer) {
    this.peers.delete(p.id)
    clearTimeout(p.timer)
    p.pc.ontrack = p.pc.onicecandidate = p.pc.onconnectionstatechange = null
    p.pc.close()
    p.audio.pause()
    p.audio.srcObject = null
    p.audio.remove()
  }

  private addPeer(member: Member) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers })
    const audio = new Audio()
    audio.hidden = true
    document.body.append(audio)
    const p: Peer = {
      id: member.id, voiceId: member.voiceId!, pc, audio,
      candidates: [], queue: Promise.resolve(), failed: false, blocked: false,
    }
    this.peers.set(p.id, p)
    const watch = () => {
      clearTimeout(p.timer)
      p.failed = pc.connectionState === 'failed'
      if (!p.failed && pc.connectionState !== 'connected') {
        p.timer = setTimeout(() => { p.failed = true; this.update() }, 15000)
      }
      this.update()
    }
    pc.onconnectionstatechange = watch
    watch()
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(p, { candidate: candidate.toJSON() })
    }
    pc.ontrack = ({ track }) => {
      if (track.kind !== 'audio') return
      audio.srcObject = new MediaStream([track])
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
      p.blocked = true
    }
    if (this.peers.get(p.id) === p) this.update()
  }

  resumeAudio() {
    for (const p of this.peers.values()) if (p.blocked) void this.play(p)
  }

  private send(p: Peer, data: Signal) {
    if (this.socket.connected && this.peers.get(p.id) === p) {
      this.socket.emit('voice:signal', { to: p.id, voiceId: p.voiceId, data })
    }
  }

  private async describe(p: Peer) {
    await p.pc.setLocalDescription()
    this.send(p, { description: p.pc.localDescription!.toJSON() })
  }

  private enqueue(p: Peer, task: () => Promise<void>) {
    p.queue = p.queue.then(() => {
      if (this.peers.get(p.id) === p) return task()
    }).catch(() => {
      p.failed = true
      this.update()
    })
  }

  private onSignal: ServerEvents['voice:signal'] = ({ from, voiceId, data }) => {
    const p = this.peers.get(from)
    if (!p || p.voiceId !== voiceId) return
    this.enqueue(p, async () => {
      const { pc, candidates } = p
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
    resumeAudio: () => call.current?.resumeAudio(),
  }
}
export type Voice = ReturnType<typeof useVoice>
