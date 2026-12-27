import { home } from './routes'

// Each remote talker has their own small playout queue. Allow a little jitter
// but never accumulate a backlog of old speech after a stalled mobile network.
type Talker = { next: number; playing: Set<AudioBufferSourceNode> }

export class VoiceRelay {
  private context = new AudioContext({ latencyHint: 'interactive' })
  private loaded?: Promise<void>
  private input?: MediaStreamAudioSourceNode
  private encoder?: AudioWorkletNode
  private listeners = new Map<string, Talker>()
  private closed = false
  private generation = 0

  constructor(private update: () => void) {
    this.context.onstatechange = update
    this.resume()
  }

  get blocked() { return this.context.state !== 'running' }
  resume() {
    if (this.blocked && !this.closed) void this.context.resume().catch(this.update)
  }

  async capture(stream: MediaStream, send: (frame: ArrayBuffer) => void) {
    const ctx = this.context
    const generation = ++this.generation
    if (this.encoder) return
    this.loaded ??= ctx.audioWorklet.addModule(home + 'voice-capture.js')
    await this.loaded
    if (this.closed || generation !== this.generation || !stream.getAudioTracks()[0]?.enabled) return
    const encoder = this.encoder = new AudioWorkletNode(ctx, 'seans-voice', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
    })
    encoder.port.onmessage = event => {
      if (encoder === this.encoder && stream.getAudioTracks()[0]?.enabled) send(event.data)
    }
    this.input = ctx.createMediaStreamSource(stream)
    this.input.connect(encoder)
    encoder.connect(ctx.destination)
  }

  mute() {
    this.generation++
    this.input?.disconnect()
    this.input = undefined
    this.encoder?.port.close()
    this.encoder?.disconnect()
    this.encoder = undefined
  }

  play(id: string, data: ArrayBuffer) {
    if (this.blocked || this.closed || !(data instanceof ArrayBuffer) || data.byteLength !== 1280) return
    const ctx = this.context
    const talker: Talker = this.listeners.get(id) ?? { next: 0, playing: new Set() }
    this.listeners.set(id, talker)
    if (talker.next > ctx.currentTime + 0.22) return
    const frame = new Int16Array(data)
    const buffer = ctx.createBuffer(1, frame.length, 16000)
    const output = buffer.getChannelData(0)
    for (let i = 0; i < frame.length; i++) output[i] = frame[i] / 32768
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    if (talker.next < ctx.currentTime + 0.004) talker.next = ctx.currentTime + 0.065
    source.start(talker.next)
    talker.next += buffer.duration
    talker.playing.add(source)
    source.onended = () => { source.disconnect(); talker.playing.delete(source) }
  }

  silence(id: string) {
    const talker = this.listeners.get(id)
    if (!talker) return
    this.listeners.delete(id)
    for (const source of talker.playing) {
      source.disconnect()
      source.stop()
    }
  }

  close() {
    this.closed = true
    this.mute()
    for (const id of this.listeners.keys()) this.silence(id)
    this.context.onstatechange = null
    void this.context.close().catch(() => {})
  }
}
