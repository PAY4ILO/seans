// Only the packaged WebView can supply the private port. No messages from
// embedded players or third-party frames are treated as screen frames.
export const androidApp = navigator.userAgent.includes('SeansAndroid/')
export const mobile = androidApp || /Android|iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export const androidDownload = 'https://github.com/PAY4ILO/seans/releases/latest/download/Seans.apk'
export const windowsDownload = 'https://github.com/PAY4ILO/seans/releases/latest/download/Seans-Windows.exe'
let port: MessagePort | undefined
let stop: (() => void) | undefined

if (androidApp) window.addEventListener('message', event => {
  if (event.data !== 'seans:native' || port || !event.ports[0] || window !== window.top) return
  port = event.ports[0]
  port.start()
})

export function stopAndroid() { stop?.() }
export function voiceActive(active: boolean) { port?.postMessage(active ? 'voice:start' : 'voice:stop') }
export function androidPip() { port?.postMessage('pip:video') }

export async function captureAndroid(height: number, fps: number): Promise<MediaStream> {
  const channel = port
  if (!channel) throw Error('Связь с приложением ещё не готова. Повторите через несколько секунд.')
  stopAndroid()
  const ctx = new AudioContext({ latencyHint: 'interactive' })
  const destination = ctx.createMediaStreamDestination()
  void ctx.resume().catch(() => {})
  const canvas = document.createElement('canvas')
  const draw = canvas.getContext('2d', { alpha: false })!
  const image = new Image()
  let audio = false, done = false, next = 0
  let capture: MediaStream | undefined
  return new Promise<MediaStream>((resolve, reject) => {
    const timer = setTimeout(() => finish('Нет ответа от Android. Выберите экран и подтвердите показ.'), 90000)
    function finish(reason: string) {
      if (done) return
      done = true
      clearTimeout(timer)
      stop = undefined
      channel!.onmessage = null
      channel!.postMessage('stop')
      destination.stream.getTracks().forEach(t => t.stop())
      void ctx.close().catch(() => {})
      const video = capture?.getVideoTracks()[0]
      if (video) {
        video.stop()
        video.dispatchEvent(new Event('ended'))
      } else reject(Error(reason))
    }
    stop = () => finish('Показ экрана отменён.')
    image.onload = () => {
      if (done) return
      if (canvas.width !== image.width || canvas.height !== image.height) {
        canvas.width = image.width
        canvas.height = image.height
      }
      draw.drawImage(image, 0, 0)
      if (!capture) {
        try {
          capture = canvas.captureStream(fps)
          if (audio) capture.addTrack(destination.stream.getAudioTracks()[0])
          clearTimeout(timer)
          resolve(capture)
        } catch { finish('Для показа обновите Android System WebView.') }
      }
      channel.postMessage('frameDone')
    }
    image.onerror = () => finish('Не удалось получить кадр с телефона. Начните показ заново.')
    channel.onmessage = ({ data }: MessageEvent<string>) => {
      if (done) return
      if (data === 'end') return finish('Показ экрана отменён или завершён в Android.')
      if (data === 'audio') { audio = true; return }
      if (data === 'silent') {
        audio = false
        const track = capture?.getAudioTracks()[0]
        if (track) { track.stop(); track.dispatchEvent(new Event('ended')) }
        return
      }
      if (data.startsWith('v')) image.src = 'data:image/jpeg;base64,' + data.slice(1)
      if (audio && data.startsWith('a') && ctx.state === 'running') {
        if (next - ctx.currentTime > 0.18) return
        const bytes = Uint8Array.from(atob(data.slice(1)), c => c.charCodeAt(0))
        const samples = new Int16Array(bytes.buffer)
        const b = ctx.createBuffer(1, samples.length, 48000)
        const out = b.getChannelData(0)
        for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768
        const source = ctx.createBufferSource()
        source.buffer = b
        source.connect(destination)
        source.onended = () => source.disconnect()
        if (next <= ctx.currentTime) next = ctx.currentTime + 0.05
        source.start(next)
        next += b.duration
      }
    }
    channel.postMessage('quality:' + height + ':' + fps)
    channel.postMessage('start')
  })
}
