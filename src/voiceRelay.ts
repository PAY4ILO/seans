import { home } from './routes'

type Channel = {
  analyser: AnalyserNode
  gain: GainNode
  input?: MediaStreamAudioSourceNode
  activeUntil: number
  speaking: boolean
  next: number
  jitter: number
  playing: Set<AudioBufferSourceNode>
}

// A single audio context mixes both WebRTC and relayed speech. Each input is
// metered before its own gain, so local volume never changes the speaker ring.
export class VoiceRelay {
  private context = new AudioContext({ latencyHint: 'interactive' })
  private loaded?: Promise<void>
  private input?: MediaStreamAudioSourceNode
  private encoder?: AudioWorkletNode
  private channels = new Map<string, Channel>()
  private closed = false
  private generation = 0
  private monitor: number
  private samples = new Float32Array(1024)

  constructor(private update: () => void) {
    this.context.onstatechange = update
    this.resume()
    this.monitor = window.setInterval(() => this.measure(), 80)
  }

  get blocked() { return this.context.state !== 'running' }
  resume() {
    if (this.blocked && !this.closed) void this.context.resume().catch(this.update)
  }

  private channel(id: string) {
    let channel = this.channels.get(id)
    if (channel) return channel
    const analyser = this.context.createAnalyser()
    analyser.fftSize = this.samples.length
    const gain = this.context.createGain()
    // The empty id belongs to our microphone. Never route it to the speakers.
    if (id) analyser.connect(gain).connect(this.context.destination)
    channel = { analyser, gain, activeUntil: 0, speaking: false, next: 0, jitter: .03, playing: new Set() }
    this.channels.set(id, channel)
    return channel
  }

  attach(id: string, stream: MediaStream) {
    const channel = this.channel(id)
    channel.input?.disconnect()
    channel.input = this.context.createMediaStreamSource(stream)
    channel.input.connect(channel.analyser)
  }

  setLevel(id: string, level: number) {
    const { gain } = this.channel(id)
    if (level === 0) {
      gain.gain.cancelScheduledValues(this.context.currentTime)
      gain.gain.setValueAtTime(0, this.context.currentTime)
    } else gain.gain.setTargetAtTime(level, this.context.currentTime, .008)
  }

  speaking(id: string) { return !!this.channels.get(id)?.speaking }

  private measure() {
    const now = performance.now()
    let changed = false
    for (const channel of this.channels.values()) {
      if (!this.blocked && (channel.input || channel.playing.size)) {
        channel.analyser.getFloatTimeDomainData(this.samples)
        let sum = 0
        for (const sample of this.samples) sum += sample * sample
        if (sum / this.samples.length > .0001) channel.activeUntil = now + 300
      }
      const active = channel.activeUntil > now
      if (channel.speaking === active) continue
      channel.speaking = active
      changed = true
    }
    if (changed) this.update()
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
    const talker = this.channel(id)
    const lead = talker.next - ctx.currentTime
    // Start at 30 ms. Add slack after an underrun on an active connection,
    // and bound queued audio to avoid replaying old speech after a stall.
    if (lead > .15) return
    if (lead < .004) {
      talker.jitter = !talker.next || lead < -.25 ? .03 : Math.min(.09, talker.jitter + .015)
      talker.next = ctx.currentTime + talker.jitter
    }
    const frame = new Int16Array(data)
    const buffer = ctx.createBuffer(1, frame.length, 16000)
    const output = buffer.getChannelData(0)
    for (let i = 0; i < frame.length; i++) output[i] = frame[i] / 32768
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(talker.analyser)
    source.start(talker.next)
    talker.next += buffer.duration
    talker.playing.add(source)
    source.onended = () => { source.disconnect(); talker.playing.delete(source) }
  }

  silence(id: string) {
    const talker = this.channels.get(id)
    if (!talker) return
    talker.next = talker.activeUntil = 0
    talker.speaking = false
    for (const source of talker.playing) {
      source.disconnect()
      source.stop()
    }
    talker.playing.clear()
  }

  remove(id: string) {
    this.silence(id)
    const channel = this.channels.get(id)
    channel?.input?.disconnect()
    channel?.analyser.disconnect()
    channel?.gain.disconnect()
    this.channels.delete(id)
  }

  close() {
    this.closed = true
    window.clearInterval(this.monitor)
    this.mute()
    for (const id of this.channels.keys()) this.remove(id)
    this.context.onstatechange = null
    void this.context.close().catch(() => {})
  }
}
