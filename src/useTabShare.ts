import { useEffect, useRef, useState } from 'react'
import type { Room, ServerEvents, Signal, Watch } from '../shared/protocol'
import type { Notice } from './common'
import { socket } from './connection'
import { RelayVideo, relayTab } from './screenRelay'
import { androidApp, captureAndroid, stopAndroid } from './androidCapture'

type State = {
  stream: MediaStream | null
  relayURL?: string
  viaServer?: boolean
  screen?: boolean
  status: string
  error: string
  pending: boolean
  hasAudio: boolean
}
const idle: State = { stream: null, status: '', error: '', pending: false, hasAudio: false }
const audioHint = 'Нет аудиодорожки. Проверьте разрешение на передачу звука при выборе источника.'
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
  private relays = new Map<string, { attempt: string; stop: () => void }>()
  private subscription?: Watch
  private relayVideo?: RelayVideo
  private relayTimer?: ReturnType<typeof setTimeout>
  private mediaId = ''
  private room: Room
  private capture: MediaStream | null = null
  private screen = false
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
    socket.on('share:relay', this.onRelay)
    socket.on('share:part', this.onPart)
    socket.on('share:cancel', this.onCancel)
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
    socket.off('share:relay', this.onRelay)
    socket.off('share:part', this.onPart)
    socket.off('share:cancel', this.onCancel)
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
    this.unsubscribe()
    for (const relay of this.relays.values()) relay.stop()
    this.relays.clear()
    release(this.capture)
    if (androidApp) stopAndroid()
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
      for (const id of this.relays.keys()) {
        if (!room.members.some(m => m.id === id)) this.stopRelay(id)
      }
    } else if (this.mediaId !== id) {
      this.mediaId = id
      this.retry()
    }
  }

  async start(screen = false) {
    if (this.pending || this.mediaId || !socket.connected || !this.host) return
    if (!window.isSecureContext) return this.notify('Для показа вкладки нужен HTTPS или localhost.')
    if ((!window.RTCPeerConnection && !window.MediaRecorder) || (!androidApp && !navigator.mediaDevices?.getDisplayMedia)) {
      return this.notify('Для показа используйте приложение Android или Chrome или Edge на компьютере.')
    }
    this.screen = screen
    const revision = ++this.revision
    this.pending = true
    this.render({ ...idle, pending: true, screen, status: 'Выберите источник…' })
    try {
      const desktop = { ...captureOptions, video: { ...captureOptions.video, displaySurface: 'monitor' },
        monitorTypeSurfaces: 'include', systemAudio: 'include', windowAudio: 'window' }
      const stream = androidApp && screen ? await captureAndroid()
        : await navigator.mediaDevices.getDisplayMedia(screen ? desktop : captureOptions)
      if (revision !== this.revision) return release(stream)
      this.capture = stream
      const video = stream.getVideoTracks()[0]
      // Picker options are only hints. Never publish an unverified surface.
      const surface = video?.getSettings().displaySurface
      if (!screen && surface !== 'browser') {
        throw new Error('Для показа выберите отдельную вкладку браузера. Окно и весь экран не передаются.')
      }
      if (screen && !androidApp && surface !== 'window' && surface !== 'monitor') {
        throw new Error('Выберите окно или весь экран. Для вкладок есть отдельная кнопка.')
      }
      // Some browser captures send two quick initial frames and then only
      // update on changes. With slow video this produces gaps in the WebM
      // timeline. A minimum cadence can only be requested *after* selection.
      if (!androidApp && video.applyConstraints) {
        try {
          await video.applyConstraints({
            ...video.getConstraints(), frameRate: { min: 20, ideal: 30, max: 30 },
          })
        } catch { /* Older capture sources can still send their native cadence. */ }
        if (revision !== this.revision) return release(stream)
      }
      if (!socket.connected || !this.host || video.readyState === 'ended') {
        throw new Error('Не удалось начать показ. Проверьте соединение и выберите источник снова.')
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
          ? 'Показ отменён или браузер не разрешил захват.'
          : 'Не удалось начать показ. Проверьте разрешения браузера.')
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
    const audio = hasAudio ? 'со звуком' : 'без звука'
    const viaServer = this.relays.size ? ' · Через сервер: ' + this.relays.size : ''
    this.render({ ...idle, stream, screen: this.screen, hasAudio,
      status: (this.screen ? 'Показываете экран ' : 'Показываете вкладку ') + audio + viaServer })
  }

  retry = () => {
    if (this.host || !this.mediaId || !socket.connected) return
    this.unsubscribe()
    release(this.incoming)
    this.incoming = null
    if (!window.RTCPeerConnection) return this.useRelay()
    const watch = { mediaId: this.mediaId, attempt: crypto.getRandomValues(new Uint32Array(4)).join('-') }
    this.render({ ...idle, status: 'Подключаемся к трансляции…' })
    try {
      const p = this.connect(this.room.hostId, watch)
      socket.timeout(7000).emit('share:watch', watch, (err, reply) => {
        if (err) this.fail(p)
        else if (!reply.ok) this.fail(p, reply.error)
      })
    } catch {
      this.useRelay()
    }
  }

  private onWatch: ServerEvents['share:watch'] = ({ from, mediaId, attempt }) => {
    if (!this.host || !this.capture || mediaId !== this.mediaId || !this.room.members.some(m => m.id === from)) return
    this.stopRelay(from)
    if (!window.RTCPeerConnection) return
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
      // The viewer will request the relay on timeout.
    }
  }

  private remove(p: Peer) {
    this.peers.delete(p.id)
    clearTimeout(p.timer)
    p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null
    p.pc.close()
  }

  private fail(p: Peer, message?: string) {
    if (this.peers.get(p.id) !== p) return
    this.remove(p)
    if (this.host) return
    release(this.incoming)
    this.incoming = null
    if (message) this.render({ ...idle, error: message })
    else this.useRelay()
  }

  private stopRelay(id: string) {
    const relay = this.relays.get(id)
    if (!relay) return
    relay.stop()
    this.relays.delete(id)
    this.publishPreview()
  }

  private onCancel: ServerEvents['share:cancel'] = ({ from, mediaId, attempt }) => {
    if (mediaId === this.mediaId && this.relays.get(from)?.attempt === attempt) this.stopRelay(from)
  }

  private onRelay: ServerEvents['share:relay'] = ({ from, mediaId, attempt }) => {
    if (!this.host || !this.capture || mediaId !== this.mediaId || !this.room.members.some(m => m.id === from)) return
    const old = this.peers.get(from)
    if (old) this.remove(old)
    this.stopRelay(from)
    const failed = () => {
      this.stopRelay(from)
      if (socket.connected) socket.emit('share:part', { mediaId, attempt, to: from, data: new ArrayBuffer(0), error: true })
      this.notify('Не удалось передать видео через сервер. Проверьте скорость отдачи и попробуйте ещё раз.')
    }
    try {
      const stop = relayTab(this.capture, { mediaId, attempt }, from, failed)
      this.relays.set(from, { attempt, stop })
      this.publishPreview()
    } catch { failed() }
  }

  private unsubscribe() {
    if (this.subscription && socket.connected) socket.emit('share:cancel', this.subscription)
    this.subscription = undefined
    clearTimeout(this.relayTimer)
    this.relayVideo?.close()
    this.relayVideo = undefined
  }

  relayError = (reason = 'Не удалось получить видео через сервер. Проверьте сеть и повторите подключение.') => {
    if (!this.subscription) return
    this.unsubscribe()
    this.render({ ...idle, error: reason })
  }

  private expectPart() {
    clearTimeout(this.relayTimer)
    this.relayTimer = setTimeout(this.relayError, 15000)
  }

  useRelay = () => {
    if (this.host || this.subscription || !socket.connected || !this.mediaId) return
    for (const p of this.peers.values()) this.remove(p)
    release(this.incoming)
    this.incoming = null
    if (!window.MediaSource) {
      this.render({ ...idle, error: 'Браузер не поддерживает запасной способ показа. Откройте ссылку в Edge или Chrome.' })
      return
    }
    const watch = { mediaId: this.mediaId, attempt: crypto.getRandomValues(new Uint32Array(4)).join('-') }
    this.subscription = watch
    this.render({ ...idle, viaServer: true, status: 'Подключаем видео через сервер…' })
    this.expectPart()
    socket.timeout(8000).emit('share:relay', watch, (err, reply) => {
      if (this.subscription !== watch) return
      if (err) this.relayError()
      else if (!reply.ok) this.relayError(reply.error)
    })
  }

  private onPart: ServerEvents['share:part'] = ({ mediaId, attempt, data, mime, error }) => {
    if (!this.subscription || this.subscription.attempt !== attempt || this.mediaId !== mediaId) return
    if (error) return this.relayError()
    this.expectPart()
    if (!this.relayVideo) {
      if (!mime || !RelayVideo.supports(mime)) {
        return this.relayError('Этот браузер не поддерживает поток WebM. Откройте комнату в Edge или Chrome.')
      }
      this.relayVideo = new RelayVideo(mime, this.relayError)
      this.render({ ...idle, viaServer: true, relayURL: this.relayVideo.url, hasAudio: mime.includes('opus'), status: 'Показ через сервер' })
    }
    this.relayVideo.feed(data)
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
          this.render({ ...idle, stream, hasAudio: !!stream.getAudioTracks().length, status: 'Прямой показ' })
        }
      }
    }
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(p, { candidate: candidate.toJSON() })
    }
    const check = () => {
      clearTimeout(p.timer)
      if (pc.connectionState === 'failed') this.fail(p)
      else if (pc.connectionState !== 'connected') p.timer = setTimeout(() => this.fail(p), this.host ? 12000 : 5500)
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
    startScreen: async () => { await cast.current?.start(true) },
    stop: () => cast.current?.stop(),
    retry: () => cast.current?.retry(),
    useRelay: () => cast.current?.useRelay(),
    relayError: () => cast.current?.relayError(),
  }
}
export type TabShare = ReturnType<typeof useTabShare>
