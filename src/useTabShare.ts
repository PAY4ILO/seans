import {fileSource} from './Movie'
import { useEffect, useRef, useState } from 'react'
import type { Room, ServerEvents, Share, Signal, Watch } from '../shared/protocol'
import type { Notice } from './common'
import { socket } from './connection'
import { RelayVideo, relayTab } from './screenRelay'
import { androidApp, captureAndroid, stopAndroid } from './androidCapture'
import { adapt, configureSender, constraints, initialLevel, readNetwork, readQuality,
  type Adaptation, type Network, type Quality, type Received } from './shareQuality'

type View = {
  stream: MediaStream | null
  relayURL?: string
  viaServer?: boolean
  status: string
  error: string
}
type State = View & {
  movie?: HTMLVideoElement
  selectedId: string
  capture: MediaStream | null
  screen: boolean
  pending: boolean
  network?: Network
}
const empty: View = { stream: null, status: '', error: '' }
const idle: State = { ...empty, selectedId: '', capture: null, pending: false, screen: false }
const audioHint = 'Нет аудиодорожки. Проверьте разрешение на передачу звука при выборе источника.'
const hasAudio = (stream: MediaStream | null) => !!stream?.getAudioTracks().some(t => t.readyState === 'live')
type Peer = Watch & {
  id: string
  pc: RTCPeerConnection
  sending: boolean
  queue: Promise<void>
  candidates: RTCIceCandidateInit[]
  timer?: ReturnType<typeof setTimeout>
  sender?: RTCRtpSender
  adaptation: Adaptation
  received?: Received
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

// Older room servers announce a single active share in player.
function broadcasts(room: Room): Share[] {
  const {media, playing} = room.player
  return room.shares ?? (media?.kind === 'screen' ? [{media, ownerId: room.hostId, playing}] : [])
}

function watch(mediaId: string) {
  return { mediaId, attempt: crypto.getRandomValues(new Uint32Array(4)).join('-') }
}

// Publishing and watching are independent. Each pair of broadcasters may have
// two connections in opposite directions, distinguished by the share id.
class TabCast {
  private peers = new Map<string, Peer>()
  private relays = new Map<string, { attempt: string; stop: () => void }>()
  private subscription?: Watch
  private relayVideo?: RelayVideo
  private relayTimer?: ReturnType<typeof setTimeout>
  private statsTimer?: ReturnType<typeof setInterval>
  private reading = false
  private network?: Network
  private ownId = ''
  private selectedId = ''
  private view = empty
  private capture: MediaStream | null = null
  private movie?: ReturnType<typeof fileSource>
  private screen = false
  private incoming: MediaStream | null = null
  private pending = false
  private revision = 0
  private applying = Promise.resolve()

  constructor(
    private room: Room, private selfId: string, private iceServers: RTCIceServer[],
    private notify: Notice, private render: (state: State) => void, private quality: Quality,
  ) {
    socket.on('share:watch', this.onWatch)
    socket.on('share:signal', this.onSignal)
    socket.on('share:relay', this.onRelay)
    socket.on('share:part', this.onPart)
    socket.on('share:cancel', this.onCancel)
    socket.on('room', this.sync)
    socket.on('disconnect', this.disconnect)
    socket.on('replaced', this.disconnect)
    socket.on('kicked', this.disconnect)
    window.addEventListener('pagehide', this.leave)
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
    socket.off('kicked', this.disconnect)
    window.removeEventListener('pagehide', this.leave)
    this.render = () => {}
    this.leave()
  }

  private get canShare() {
    return this.selfId === this.room.hostId || this.room.members.some(m => m.id === this.selfId && m.canShare)
  }

  private update(view?: View) {
    if (view) this.view = view
    const { pending, screen, selectedId, capture, network } = this
    if (this.ownId && selectedId === this.ownId) {
      const audio = hasAudio(capture) ? 'со звуком' : 'без звука'
      const relay = this.relays.size ? ' · Через узел комнаты: ' + this.relays.size : ''
      this.view = { ...empty, stream: capture,
        status: (this.movie ? 'Показываете фильм ' : screen ? 'Показываете экран ' : 'Показываете вкладку ') + audio + relay }
    }
    this.render({ ...this.view, movie:this.movie?.el, capture, screen, pending, selectedId, network })
  }

  private disconnect = () => {
    this.clearCapture()
    this.unsubscribe()
    this.selectedId = ''
    clearInterval(this.statsTimer)
    this.statsTimer = undefined
    this.update(empty)
  }

  private leave = () => {
    if (this.ownId) endShare(this.ownId)
    this.disconnect()
  }

  stop = () => {
    if (this.ownId) endShare(this.ownId)
    this.clearCapture()
    this.update()
  }

  private clearCapture() {
    this.revision++
    this.pending = false
    if (this.ownId && this.ownId === this.selectedId) this.view = empty
    this.ownId = ''
    for (const p of this.peers.values()) if (p.sending) this.remove(p)
    for (const relay of this.relays.values()) relay.stop()
    this.relays.clear()
    this.movie?.close()
    this.movie = undefined
    release(this.capture)
    this.capture = null
    if (androidApp) stopAndroid()
  }

  private sync = (room: Room) => {
    if (room.id !== this.room.id) return
    this.room = room
    const shares = broadcasts(room)
    const own = shares.find(s => s.ownerId === this.selfId)
    if ((this.ownId && this.ownId !== own?.media.id) || (this.pending && !this.canShare)) {
      this.clearCapture()
      this.update()
    }
    if (own) {
      if (!this.capture) return endShare(own.media.id)
      this.ownId = own.media.id
      for (const p of this.peers.values()) {
        if (p.sending && !room.members.some(m => m.id === p.id)) this.remove(p)
      }
      for (const id of this.relays.keys()) {
        if (!room.members.some(m => m.id === id)) this.stopRelay(id)
      }
    }
    if (shares.length && !this.statsTimer) this.statsTimer = setInterval(this.readStats, 2000)
    if (!shares.length) {
      clearInterval(this.statsTimer)
      this.statsTimer = undefined
    }
    if (!shares.some(s => s.media.id === this.selectedId)) this.select(shares[0]?.media.id ?? '')
  }

  select = (id: string) => {
    if (this.selectedId === id) return
    if (id && !broadcasts(this.room).some(s => s.media.id === id)) return
    this.unsubscribe()
    this.selectedId = id
    this.update(empty)
    if (id && id !== this.ownId) this.retry()
  }

  setQuality(q: Quality) {
    this.quality = q
    const video = this.capture?.getVideoTracks()[0]
    if (!video || this.pending || androidApp) return
    this.applying = this.applying.then(async () => {
      if (video.readyState !== 'live' || q !== this.quality) return
      try { await video.applyConstraints(constraints(q)) }
      catch { this.notify('Источник ограничивает разрешение или частоту кадров.') }
      for (const p of this.peers.values()) {
        if (!p.sender) continue
        p.adaptation = initialLevel()
        this.tune(p)
      }
    })
  }

  private tune(p: Peer) {
    this.enqueue(p, async () => {
      if (p.sender) await configureSender(p.sender, this.quality, p.adaptation.level).catch(() => {})
    })
  }

  private readStats = async () => {
    if (this.reading || !this.selectedId) return
    this.reading = true
    const id = this.selectedId
    try {
      const samples: Network[] = []
      await Promise.all(Array.from(this.peers.values(), async p => {
        if (p.pc.connectionState !== 'connected') return
        const stats = await p.pc.getStats().catch(() => null)
        if (!stats || p.pc.connectionState !== 'connected') return
        const { network, counts } = readNetwork(stats, p.sending, p.received)
        p.received = counts
        if (p.mediaId === id) samples.push(network)
        if (p.sender) {
          const previous = p.adaptation.level
          p.adaptation = adapt(this.quality, p.adaptation, network)
          if (previous !== p.adaptation.level) this.tune(p)
        }
      }))
      if (id !== this.selectedId) return
      // For a sender, show the least healthy viewer rather than optimistic averages.
      const score = (s: Network) => (s.loss ?? 0) * 3000 + (s.rtt ?? 0)
      this.network = samples.sort((a, b) => score(b) - score(a))[0]
      if (!this.network && (this.view.viaServer || this.relays.size) && socket.connected) {
        const start = performance.now()
        const response = await socket.timeout(1800).emitWithAck('clock').catch(() => null)
        if (id !== this.selectedId) return
        this.network = { route: 'Узел комнаты · ' + (socket.io?.engine?.transport?.name || 'WebRTC'),
          rtt: response ? Math.round(performance.now() - start) : undefined }
      }
      this.update()
    } finally { this.reading = false }
  }

  async start(screen = false, file?: File) {
    if (this.pending || this.ownId || !socket.connected || !this.canShare) return
    if (!window.isSecureContext) return this.notify('Для показа нужен HTTPS или localhost.')
    if ((!window.RTCPeerConnection && !window.MediaRecorder) || (!file && !androidApp && !navigator.mediaDevices?.getDisplayMedia)) {
      return this.notify('Для показа используйте приложение Android или Chrome или Edge на компьютере.')
    }
    this.screen = screen
    const revision = ++this.revision
    this.pending = true
    this.update()
    try {
      const q = this.quality
      const captureOptions = {
        video: { ...constraints(q), displaySurface: screen ? 'monitor' : 'browser' },
        audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
        monitorTypeSurfaces: screen ? 'include' : 'exclude', systemAudio: screen ? 'include' : 'exclude',
        windowAudio: screen ? 'window' : 'exclude',
      }
      if (file) this.movie = fileSource(file)
      const stream = this.movie ? await this.movie.open() : androidApp && screen ? await captureAndroid(q.height, q.fps)
        : await navigator.mediaDevices.getDisplayMedia(captureOptions)
      if (revision !== this.revision) return release(stream)
      this.capture = stream
      const video = stream.getVideoTracks()[0]
      // Picker options are only hints. Never publish an unverified surface.
      const surface = video?.getSettings().displaySurface
      if (!video) throw Error('В файле нет видеодорожки.')
      if (!file && !screen && surface !== 'browser') {
        throw new Error('Для показа выберите отдельную вкладку браузера. Окно и весь экран не передаются.')
      }
      if (!file && screen && !androidApp && surface !== 'window' && surface !== 'monitor') {
        throw new Error('Выберите окно или весь экран. Для вкладок есть отдельная кнопка.')
      }
      if ('contentHint' in video) video.contentHint = 'motion'
      if (!file && !androidApp && video.applyConstraints) {
        try {
          await video.applyConstraints({
            ...constraints(q), frameRate: { min: 20, ideal: q.fps, max: q.fps },
          })
        } catch { /* Some sources use a lower native frame rate. */ }
        if (revision !== this.revision) return release(stream)
      }
      if (!socket.connected || !this.canShare || video.readyState === 'ended') {
        throw new Error('Не удалось начать показ. Проверьте соединение и выберите источник снова.')
      }
      video.onended = this.stop
      if (this.movie) {
        this.movie.el.onended = this.stop
        this.movie.el.onerror = () => { this.stop(); this.notify('Воспроизведение файла прервано.') }
      }
      const audio = stream.getAudioTracks()[0]
      if (audio) audio.onended = () => { this.update(); this.notify(audioHint) }
      const result = await socket.timeout(8000).emitWithAck('source', { kind: 'screen' })
      if (!result.ok) throw new Error(result.error)
      if (revision !== this.revision) return endShare(result.data.id)
      this.ownId = result.data.id
      this.pending = false
      this.select(this.ownId)
      this.update()
      if (!file && (!audio || audio.readyState === 'ended')) this.notify(audioHint)
    } catch (e) {
      if (revision !== this.revision) return
      this.stop()
      if (e instanceof DOMException) {
        this.notify(e.name === 'NotAllowedError' || e.name === 'AbortError'
          ? 'Показ отменён или браузер не разрешил захват.'
          : 'Не удалось начать показ. Проверьте разрешения браузера.')
      } else {
        this.notify(e instanceof Error && e.message !== 'operation has timed out'
          ? e.message : 'Нет ответа от узла комнаты. Попробуйте начать показ снова.')
      }
    }
  }

  retry = () => {
    const share = broadcasts(this.room).find(s => s.media.id === this.selectedId)
    if (!share || share.ownerId === this.selfId || !socket.connected) return
    this.unsubscribe()
    if (!window.RTCPeerConnection) return this.useRelay()
    const request = watch(this.selectedId)
    this.subscription = request
    this.update({ ...empty, status: 'Подключаемся к трансляции…' })
    try {
      const p = this.connect(share.ownerId, request, false)
      socket.timeout(7000).emit('share:watch', request, (err, reply) => {
        if (err) this.fail(p)
        else if (!reply.ok) this.fail(p, reply.error)
      })
    } catch { this.useRelay() }
  }

  private onWatch: ServerEvents['share:watch'] = ({ from, mediaId, attempt }) => {
    if (!this.capture || mediaId !== this.ownId || !this.room.members.some(m => m.id === from)) return
    this.stopRelay(from)
    if (!window.RTCPeerConnection) return
    try {
      const p = this.connect(from, { mediaId, attempt }, true)
      const source = this.capture
      this.enqueue(p, async () => {
        for (const track of source.getTracks()) {
          const {sender} = p.pc.addTransceiver(track, { direction: 'sendonly', streams: [source] })
          if (track.kind === 'video') p.sender = sender
        }
        await this.describe(p)
      })
    } catch {
      // The viewer will request the relay on timeout.
    }
  }

  private remove(p: Peer) {
    this.peers.delete(p.mediaId + ':' + p.id)
    clearTimeout(p.timer)
    p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null
    p.pc.close()
  }

  private fail(p: Peer, message?: string) {
    if (this.peers.get(p.mediaId + ':' + p.id) !== p) return
    this.remove(p)
    if (p.sending) return
    if (message) this.relayError(message)
    else this.useRelay()
  }

  private stopRelay(id: string) {
    const relay = this.relays.get(id)
    if (!relay) return
    relay.stop()
    this.relays.delete(id)
    this.update()
  }

  private onCancel: ServerEvents['share:cancel'] = ({ from, mediaId, attempt }) => {
    if (mediaId !== this.ownId) return
    if (this.relays.get(from)?.attempt === attempt) this.stopRelay(from)
    const p = this.peers.get(mediaId + ':' + from)
    if (p?.attempt === attempt) this.remove(p)
  }

  private onRelay: ServerEvents['share:relay'] = ({ from, mediaId, attempt }) => {
    if (!this.capture || mediaId !== this.ownId || !this.room.members.some(m => m.id === from)) return
    const old = this.peers.get(mediaId + ':' + from)
    if (old) this.remove(old)
    this.stopRelay(from)
    const failed = () => {
      this.stopRelay(from)
      if (socket.connected) socket.emit('share:part', { mediaId, attempt, to: from, data: new ArrayBuffer(0), error: true })
      this.notify('Не удалось передать видео через узел комнаты. Проверьте скорость отдачи и попробуйте ещё раз.')
    }
    try {
      const stop = relayTab(this.capture, { mediaId, attempt }, from, failed)
      this.relays.set(from, { attempt, stop })
      this.update()
    } catch { failed() }
  }

  private unsubscribe() {
    if (this.subscription && socket.connected) socket.emit('share:cancel', this.subscription)
    this.subscription = undefined
    for (const p of this.peers.values()) if (!p.sending) this.remove(p)
    release(this.incoming)
    this.incoming = null
    clearTimeout(this.relayTimer)
    this.relayVideo?.close()
    this.relayVideo = undefined
    this.network = undefined
  }

  relayError = (reason = 'Не удалось получить видео через узел комнаты. Проверьте сеть и повторите подключение.') => {
    if (!this.subscription) return
    this.unsubscribe()
    this.update({ ...empty, error: reason })
  }

  private expectPart() {
    clearTimeout(this.relayTimer)
    this.relayTimer = setTimeout(this.relayError, 15000)
  }

  useRelay = () => {
    if (this.ownId === this.selectedId || !socket.connected || !this.selectedId) return
    this.unsubscribe()
    if (!window.MediaSource) {
      this.update({ ...empty, error: 'Браузер не поддерживает запасной способ показа. Откройте ссылку в Edge или Chrome.' })
      return
    }
    const request = watch(this.selectedId)
    this.subscription = request
    this.update({ ...empty, viaServer: true, status: 'Подключаем видео через узел комнаты…' })
    this.expectPart()
    socket.timeout(8000).emit('share:relay', request, (err, reply) => {
      if (this.subscription !== request) return
      if (err) this.relayError()
      else if (!reply.ok) this.relayError(reply.error)
    })
  }

  private onPart: ServerEvents['share:part'] = ({ mediaId, attempt, data, mime, error }) => {
    if (!this.subscription || this.subscription.attempt !== attempt || this.selectedId !== mediaId) return
    if (error) return this.relayError()
    this.expectPart()
    if (!this.relayVideo) {
      if (!mime || !RelayVideo.supports(mime)) {
        return this.relayError('Этот браузер не поддерживает поток WebM. Откройте комнату в Edge или Chrome.')
      }
      this.relayVideo = new RelayVideo(mime, this.relayError)
      this.update({ ...empty, viaServer: true, relayURL: this.relayVideo.url, status: 'Показ через узел комнаты' })
    }
    this.relayVideo.feed(data)
  }

  private connect(id: string, request: Watch, sending: boolean): Peer {
    const key = request.mediaId + ':' + id
    const previous = this.peers.get(key)
    if (previous) this.remove(previous)
    const pc = new RTCPeerConnection({ iceServers: this.iceServers })
    const p: Peer = { ...request, id, pc, sending, adaptation: initialLevel(), queue: Promise.resolve(), candidates: [] }
    this.peers.set(key, p)
    if (!sending) {
      const stream = this.incoming = new MediaStream()
      pc.ontrack = ({ track, receiver }) => {
        if (this.peers.get(key) !== p) return
        if ('jitterBufferTarget' in receiver) {
          try { receiver.jitterBufferTarget = 40 } catch { /* keep browser defaults */ }
        }
        stream.addTrack(track)
        if (track.kind === 'video') track.onended = () => this.fail(p)
        if (stream.getVideoTracks().length) this.update({ ...empty, stream, status: 'Показ по WebRTC' })
      }
    }
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(p, { candidate: candidate.toJSON() })
    }
    const check = () => {
      clearTimeout(p.timer)
      if (pc.connectionState === 'failed') this.fail(p)
      else if (pc.connectionState !== 'connected') p.timer = setTimeout(() => this.fail(p), sending ? 12000 : 5500)
      else if (sending) this.tune(p)
    }
    pc.onconnectionstatechange = check
    check()
    return p
  }

  private enqueue(p: Peer, task: () => Promise<void>) {
    p.queue = p.queue.then(() => {
      if (this.peers.get(p.mediaId + ':' + p.id) === p) return task()
    }).catch(() => this.fail(p))
  }

  private send(p: Peer, data: Signal) {
    if (this.peers.get(p.mediaId + ':' + p.id) === p && socket.connected) {
      socket.emit('share:signal', { to: p.id, mediaId: p.mediaId, attempt: p.attempt, data })
    }
  }

  private async describe(p: Peer) {
    await p.pc.setLocalDescription()
    this.send(p, { description: p.pc.localDescription!.toJSON() })
  }

  private onSignal: ServerEvents['share:signal'] = ({ from, mediaId, attempt, data }) => {
    const p = this.peers.get(mediaId + ':' + from)
    if (!p || p.attempt !== attempt) return
    this.enqueue(p, async () => {
      const { pc, candidates } = p
      if ('candidate' in data) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate)
        else if (candidates.length < 128) candidates.push(data.candidate)
        return
      }
      if (data.description.type !== (p.sending ? 'answer' : 'offer')) return
      await pc.setRemoteDescription(data.description)
      if (!p.sending) await this.describe(p)
      for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate)
    })
  }
}

export function useTabShare(room: Room, selfId: string, connected: boolean, iceServers: RTCIceServer[], notify: Notice) {
  const [state, setState] = useState(idle)
  const [quality, setQuality] = useState(readQuality)
  const cast = useRef<TabCast | null>(null)
  useEffect(() => {
    if (!connected) { setState(idle); return }
    const instance = new TabCast(room, selfId, iceServers, notify, setState, quality)
    cast.current = instance
    return () => { cast.current = null; instance.dispose() }
  }, [room.id, selfId, connected, iceServers, notify])
  const shares = broadcasts(room)
  const own = shares.find(s => s.ownerId === selfId)
  const selected = shares.find(s => s.media.id === state.selectedId) ?? shares[0]
  return {
    ...state, shares, own, selected, quality, connected,
    preview: selected?.ownerId === selfId,
    hasAudio: hasAudio(state.capture),
    canShare: room.hostId === selfId || !!room.members.find(m => m.id === selfId)?.canShare,
    changeQuality: (next: Quality) => {
      setQuality(next)
      cast.current?.setQuality(next)
      try { localStorage.setItem('seans:quality', JSON.stringify(next)) } catch { /* optional */ }
    },
    select: (id: string) => cast.current?.select(id),
    start: async () => { await cast.current?.start() },
    startMovie: async (file: File) => { await cast.current?.start(true,file) },
    startScreen: async () => { await cast.current?.start(true) },
    stop: () => cast.current?.stop(),
    retry: () => cast.current?.retry(),
    useRelay: () => cast.current?.useRelay(),
    relayError: () => cast.current?.relayError(),
  }
}
export type TabShare = ReturnType<typeof useTabShare>
