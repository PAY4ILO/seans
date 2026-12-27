// Average device samples into 40 ms frames of signed 16-bit mono at 16 kHz.
// Keep fractional time between render quanta (including 44.1 kHz devices).
class VoiceFrames extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Int16Array(640)
    this.offset = this.phase = this.sum = this.count = 0
  }
  process(inputs) {
    const channel = inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i]
      this.count++
      this.phase += 16000
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      this.frame[this.offset++] = Math.round(Math.max(-1, Math.min(1, this.sum / this.count)) * 32767)
      this.sum = this.count = 0
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer])
        this.frame = new Int16Array(640)
        this.offset = 0
      }
    }
    // Nothing is written to the output: never play the local microphone.
    return true
  }
}
registerProcessor('seans-voice', VoiceFrames)
