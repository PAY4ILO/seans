import { socket } from './connection'
import type { Watch } from '../shared/protocol'

// Each fallback viewer needs an independent WebM header and a key frame,
// including when joining an existing broadcast. Only live tab tracks get here.
const videoOnly = 'video/webm;codecs=vp8'
const withAudio = 'video/webm;codecs=vp8,opus'
// Keep each WebM fragment on Trystero's ordered small-message path.
// The bulk channel for larger payloads can complete out of order.
const chunkSize = 12 * 1024

export function relayTab(stream: MediaStream, watch: Watch, to: string, failed: () => void) {
  const mime = stream.getAudioTracks().some(t => t.readyState === 'live') ? withAudio : videoOnly
  // Periodic key frames let MediaSource recover promptly after a gap in
  // the capture. Browsers without this optional setting ignore it.
  const options = {
    mimeType: mime, videoBitsPerSecond: 850000, audioBitsPerSecond: 64000,
    videoKeyFrameIntervalDuration: 1500,
  }
  const recorder = new MediaRecorder(stream, options)
  let first = true
  let stopped = false
  let queue = Promise.resolve()
  function stop() {
    stopped = true
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null
    if (recorder.state !== 'inactive') recorder.stop()
  }
  function abort() {
    if (stopped) return
    stop()
    failed()
  }
  recorder.onerror = recorder.onstop = abort
  recorder.ondataavailable = event => {
    if (!event.data.size) return
    queue = queue.then(async () => {
      if (stopped) return
      const buffer = await event.data.arrayBuffer()
      if (stopped || !socket.connected) return
      const engine = socket.io?.engine
      const ws = (engine?.transport as { ws?: WebSocket } | undefined)?.ws
      if ((engine?.writeBuffer?.length ?? 0) > 100 || (ws?.bufferedAmount ?? 0) > 2_000_000) return abort()
      for (let i = 0; i < buffer.byteLength; i += chunkSize) {
        const data = buffer.slice(i, i + chunkSize)
        socket.emit('share:part', { ...watch, to, data, mime: first ? mime : undefined })
        first = false
      }
    }).catch(abort)
  }
  recorder.start(100)
  return stop
}

// Feed the small in-memory live window into the same video element used by
// the WebRTC mode. Keeping the URL local allows normal autoplay and volume UI.
export class RelayVideo {
  private readonly media = new MediaSource()
  readonly url = URL.createObjectURL(this.media)
  private buffer?: SourceBuffer
  private parts: ArrayBuffer[] = []
  private disposed = false

  constructor(mime: string, private failed: () => void) {
    this.media.onsourceopen = () => {
      if (this.disposed || this.buffer) return
      try {
        this.buffer = this.media.addSourceBuffer(mime)
        this.buffer.onupdateend = this.flush
        this.buffer.onerror = failed
        this.flush()
      } catch { failed() }
    }
  }

  static supports(mime: string) {
    return (mime === videoOnly || mime === withAudio) && window.MediaSource?.isTypeSupported(mime)
  }

  feed(data: ArrayBuffer) {
    if (this.disposed) return
    if (this.parts.length >= 100) return this.failed()
    this.parts.push(data)
    this.flush()
  }

  private flush = () => {
    const b = this.buffer
    if (this.disposed || !b || b.updating || this.media.readyState !== 'open') return
    try {
      const ranges = b.buffered
      if (ranges.length && ranges.end(ranges.length - 1) - ranges.start(0) > 45) {
        b.remove(0, ranges.end(ranges.length - 1) - 25)
      } else if (this.parts.length) b.appendBuffer(this.parts.shift()!)
    } catch { this.failed() }
  }

  close() {
    this.disposed = true
    this.parts = []
    this.media.onsourceopen = null
    if (this.buffer) this.buffer.onupdateend = this.buffer.onerror = null
    URL.revokeObjectURL(this.url)
  }
}
