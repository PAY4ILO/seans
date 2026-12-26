import { useEffect, useRef, useState } from 'react'
import type { Room, ServerEvents, Signal, Watch } from '../shared/protocol'
import type { Notice } from './common'
import { socket } from './connection'

type State = {
  stream: MediaStream | null
  status: string
  error: string
  pending: boolean
  hasAudio: boolean
}
const idle: State = { stream: null, status: '', error: '', pending: false, hasAudio: false }
const audioHint = 'Вкладка без звука. Завершите показ и выберите её заново с включённым звуком вкладки.'
const captureOptions = {
  video: {
    displaySurface: 'browser', frameRate: { ideal: 30, max: 30 },
    width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 },
  },
  audio: true,
  selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude',
  surfaceSwitching: 'exclude', systemAudio: 'exclude',
}
type Peer = Watch & {
  id: string
  pc: RTCPeerConnection
  queue: Promise<void>
  candidates: RTCIceCandidateInit[]
  timer?: ReturnType<typeof setTimeout>
}

function release(stream: MediaStream | null) {
  stream?.getTracks().forEach(track => {
    track.onended = null
    track.stop()
  })
}

function endShare(mediaId: string) {
  if (socket.connected) socket.timeout(5000).emit('share:stop', { mediaId }, () => {})
}

// Keep signaling and snapshots in socket order. This also handles a guest's
// watch request arriving before the host's first React render of the share.
class TabCast {
  private peers = new Map<string, Peer>()
  private mediaId = ''
  private room: Room
  private capture: MediaStream | null = null
  private incoming: MediaStream | null = null
  private pending = false
  private revision = 0

  constructor(
    room: Room, private selfId: string, private iceServers: RTCIceServer[],
    private notify: Notice, private render: (state: State) => void,
  ) {
    this.room = room
    socket.on('share:watch', this.onWatch)
    socket.on('share:signal', this.onSignal)
    socket.on('room', this.sync)
    socket.on('disconnect', this.disconnect)
    socket.on('replaced', this.disconnect)
    window.addEventListener('pagehide', this.stop)
    this.render(idle)
    this.sync(room)
  }

  dispose() {
    socket.off('share:watch', this.onWatch)
    socket.off('share:signal', this.onSignal)
    socket.off('room', this.sync)
    socket.off('disconnect', this.disconnect)
    socket.off('replaced', this.disconnect)
    window.removeEventListener('pagehide', this.stop)
    this.render = () => {}
    this.stop()
  }

  private get host() { return this.selfId === this.room.hostId }
  private disconnect = () => this.clear()
  stop = () => {
    if (this.host && this.mediaId) endShare(this.mediaId)
    this.clear()
  }

  private clear() {
    this.revision++
    this.pending = false
    this.mediaId = ''
    for (const p of this.peers.values()) this.remove(p)
    release(this.capture)
    release(this.incoming)
    this.capture = this.incoming = null
    this.render(idle)
  }

  private sync = (room: Room) => {
    if (room.id !== this.room.id) return
    const sameHost = room.hostId === this.room.hostId
    this.room = room
    const media = room.player.media
    const id = media?.kind === 'screen' ? media.id : ''
    if (!sameHost || (this.mediaId && this.mediaId !== id)) this.clear()
    if (!id) return
    if (this.host) {
      if (!this.capture) return endShare(id)
      this.mediaId = id
      for (const p of this.peers.values()) {
        if (!room.members.some(m => m.id === p.id)) this.remove(p)
      }
    } else if (this.mediaId !== id) {
      this.mediaId = id
      this.retry()
    }
  }

  async start() {
    if (this.pending || this.mediaId || !socket.connected || !this.host) return
    if (!window.isSecureContext) return this.notify('Для показа вкладки нужен HTTPS или localhost.')
    if (!window.RTCPeerConnection || !navigator.mediaDevices?.getDisplayMedia) {
      return this.notify('Показ вкладки недоступен. Откройте комнату в Chrome или Edge на компьютере.')
    }
    const revision = ++this.revision
    this.pending = true
    this.render({ ...idle, pending: true, status: 'Выберите вкладку…' })
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia(captureOptions)
      if (revision !== this.revision) return release(stream)
      this.capture = stream
      const video = stream.getVideoTracks()[0]
      // Picker options are only hints. Never publish an unverified surface.
      if (video?.getSettings().displaySurface !== 'browser') {
        throw new Error('Для показа выберите отдельную вкладку браузера. Окно и весь экран не передаются.')
      }
      if (!socket.connected || !this.host || video.readyState === 'ended') {
        throw new Error('Не удалось начать показ. Проверьте соединение и выберите вкладку снова.')
      }
      video.onended = this.stop
      const audio = stream.getAudioTracks()[0]
      if (audio) audio.onended = () => { this.publishPreview(); this.notify(audioHint) }
      const result = await socket.timeout(8000).emitWithAck('source', { kind: 'screen' })
      if (!result.ok) throw new Error(result.error)
      if (revision !== this.revision) return endShare(result.data.id)
      this.mediaId = result.data.id
      this.pending = false
      this.publishPreview()
      if (!audio || audio.readyState === 'ended') this.notify(audioHint)
    } catch (e) {
      if (revision !== this.revision) return
      this.stop()
      if (e instanceof DOMException) {
        this.notify(e.name === 'NotAllowedError' || e.name === 'AbortError'
          ? 'Показ отменён или браузер не разрешил захват вкладки.'
          : 'Не удалось захватить вкладку. Проверьте разрешения браузера.')
      } else {
        this.notify(e instanceof Error && e.message !== 'operation has timed out'
          ? e.message : 'Нет ответа от сервера. Попробуйте начать показ снова.')
      }
    }
  }

  private publishPreview() {
    const stream = this.capture
    if (!stream) return
    const hasAudio = stream.getAudioTracks().some(track => track.readyState === 'live')
    this.render({ ...idle, stream, hasAudio, status: hasAudio ? 'Показываете вкладку со звуком' : 'Показываете вкладку без звука' })
  }

  retry = () => {
    if (this.host || !this.mediaId || !socket.connected) return
    release(this.incoming)
    this.incoming = null
    if (!window.RTCPeerConnection) {
      this.render({ ...idle, error: 'Этот браузер не поддерживает просмотр вкладки через WebRTC.' })
      return
    }
    const watch = { mediaId: this.mediaId, attempt: crypto.getRandomValues(new Uint32Array(4)).join('-') }
    this.render({ ...idle, status: 'Подключаемся к трансляции…' })
    try {
      const p = this.connect(this.room.hostId, watch)
      socket.timeout(7000).emit('share:watch', watch, (err, reply) => {
        if (err) this.fail(p, 'Ведущий не отвечает.')
        else if (!reply.ok) this.fail(p, reply.error)
      })
    } catch {
      this.render({ ...idle, error: 'Не удалось открыть соединение WebRTC. Проверьте настройки сети.' })
    }
  }

  private onWatch: ServerEvents['share:watch'] = ({ from, mediaId, attempt }) => {
    if (!this.host || !this.capture || mediaId !== this.mediaId || !this.room.members.some(m => m.id === from)) return
    try {
      const p = this.connect(from, { mediaId, attempt })
      const source = this.capture
      this.enqueue(p, async () => {
        for (const track of source.getTracks()) {
          p.pc.addTransceiver(track, { direction: 'sendonly', streams: [source] })
        }
        await this.describe(p)
      })
    } catch {
      this.notify('Не удалось подключить зрителя. Проверьте настройки WebRTC.')
    }
  }

  private remove(p: Peer) {
    this.peers.delete(p.id)
    clearTimeout(p.timer)
    p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null
    p.pc.close()
  }

  private fail(p: Peer, message = 'Нет связи с ведущим. Проверьте соединение и подключитесь снова.') {
    if (this.peers.get(p.id) !== p) return
    this.remove(p)
    if (this.host) return this.notify('Зритель не смог подключиться к показу вкладки.')
    release(this.incoming)
    this.incoming = null
    this.render({ ...idle, error: message })
  }

  private connect(id: string, watch: Watch): Peer {
    const previous = this.peers.get(id)
    if (previous) this.remove(previous)
    const pc = new RTCPeerConnection({ iceServers: this.iceServers })
    const p: Peer = { ...watch, id, pc, queue: Promise.resolve(), candidates: [] }
    this.peers.set(id, p)
    if (!this.host) {
      const stream = this.incoming = new MediaStream()
      pc.ontrack = ({ track }) => {
        if (this.peers.get(id) !== p) return
        stream.addTrack(track)
        if (track.kind === 'video') track.onended = () => this.fail(p)
        if (stream.getVideoTracks().length) {
          this.render({ ...idle, stream, hasAudio: !!stream.getAudioTracks().length, status: 'Трансляция вкладки' })
        }
      }
    }
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(p, { candidate: candidate.toJSON() })
    }
    const check = () => {
      clearTimeout(p.timer)
      if (pc.connectionState === 'failed') this.fail(p)
      else if (pc.connectionState !== 'connected') p.timer = setTimeout(() => this.fail(p), 20000)
    }
    pc.onconnectionstatechange = check
    check()
    return p
  }

  private enqueue(p: Peer, task: () => Promise<void>) {
    p.queue = p.queue.then(() => {
      if (this.peers.get(p.id) === p) return task()
    }).catch(() => this.fail(p))
  }

  private send(p: Peer, data: Signal) {
    if (this.peers.get(p.id) === p && socket.connected) {
      socket.emit('share:signal', { to: p.id, mediaId: p.mediaId, attempt: p.attempt, data })
    }
  }

  private async describe(p: Peer) {
    await p.pc.setLocalDescription()
    this.send(p, { description: p.pc.localDescription!.toJSON() })
  }

  private onSignal: ServerEvents['share:signal'] = ({ from, mediaId, attempt, data }) => {
    const p = this.peers.get(from)
    if (!p || p.mediaId !== mediaId || p.attempt !== attempt) return
    this.enqueue(p, async () => {
      const { pc, candidates } = p
      if ('candidate' in data) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate)
        else if (candidates.length < 128) candidates.push(data.candidate)
        return
      }
      if (data.description.type !== (this.host ? 'answer' : 'offer')) return
      await pc.setRemoteDescription(data.description)
      if (!this.host) await this.describe(p)
      for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate)
    })
  }
}

export function useTabShare(room: Room, selfId: string, connected: boolean, iceServers: RTCIceServer[], notify: Notice) {
  const [state, setState] = useState(idle)
  const cast = useRef<TabCast | null>(null)
  useEffect(() => {
    if (!connected) { setState(idle); return }
    const instance = new TabCast(room, selfId, iceServers, notify, setState)
    cast.current = instance
    return () => { cast.current = null; instance.dispose() }
  }, [room.id, selfId, connected, iceServers, notify])
  return {
    ...state,
    start: async () => { await cast.current?.start() },
    stop: () => cast.current?.stop(),
    retry: () => cast.current?.retry(),
  }
}
export type TabShare = ReturnType<typeof useTabShare>
