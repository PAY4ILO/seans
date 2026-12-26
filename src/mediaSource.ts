import type { Source } from '../shared/protocol'

export const invalidDuration = 'Нужна видеозапись с известной длительностью до 7 дней.'
export const hlsLive = 'Эта ссылка ведёт на прямой эфир. Для синхронизации нужна запись. Ведущий может показать вкладку с эфиром.'
export const hlsUnavailable = 'Не удалось открыть запись HLS. Проверьте доступ к плейлисту и фрагментам видео, включая разрешение CORS.'
const unsupportedLink = 'Нужна прямая ссылка на видео, например MP4, WebM или HLS (.m3u8). Для страницы с плеером выберите «Показать вкладку».'

export function mediaProblem(el: HTMLVideoElement, local: boolean) {
  if (el.error?.code === 3) return 'Браузер не смог декодировать видео. Проверьте файл или выберите другой кодек.'
  if (local) return 'Не удалось открыть файл. Выберите видео, которое воспроизводится в вашем браузере, например MP4 или WebM.'
  if (el.error?.code === 2) return 'Загрузка прервалась. Проверьте соединение и повторите попытку.'
  return 'Видео недоступно или кодек не поддерживается. Проверьте, открывается ли прямая ссылка без входа на сайт.'
}

// Probe links without a known extension in the host's browser before replacing
// the room's current video. Using <video> also works with a non-CORS file host.
function probe(input: string | File, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const video = document.createElement('video')
    const local = typeof input !== 'string'
    const url = local ? URL.createObjectURL(input) : input
    const cancel = () => finish('Выбор отменён.')
    const timeout = setTimeout(() => finish('Не удалось дождаться загрузки видео. Проверьте доступ к файлу.'), 15000)
    function finish(problem?: string) {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      const duration = video.duration
      video.onloadedmetadata = video.onerror = null
      video.removeAttribute('src')
      video.load()
      if (local) URL.revokeObjectURL(url)
      if (problem) reject(new Error(problem))
      else resolve(duration)
    }
    signal.addEventListener('abort', cancel, { once: true })
    video.preload = 'metadata'
    video.onloadedmetadata = () => {
      if (!video.videoWidth || !isFinite(video.duration) || !video.duration || video.duration > 604800) {
        finish(invalidDuration)
      } else finish()
    }
    video.onerror = () => finish(local ? mediaProblem(video, true) : unsupportedLink)
    video.src = url
  })
}

export function fileLength(file: File, signal: AbortSignal) {
  if (/\.m3u8?$/i.test(file.name)) {
    throw new Error('Для плейлиста HLS используйте прямую ссылку в разделе «По ссылке».')
  }
  return probe(file, signal)
}

// Chromium may reject a playlist in <video>. Read only its signature, and
// cancel the request even if a server starts sending a large binary instead.
async function playlist(url: string, signal: AbortSignal) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timeout = setTimeout(cancel, 4000)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const res = await fetch(url, { signal: controller.signal, credentials: 'omit' })
    if (!res.ok || !res.body) return false
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let prefix = ''
    while (prefix.length < 7) {
      const { done, value } = await reader.read()
      if (done) break
      prefix += decoder.decode(value.subarray(0, 64), { stream: true })
    }
    return prefix.startsWith('#EXTM3U')
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

export async function videoLink(link: string, signal: AbortSignal): Promise<Source> {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    throw new Error(unsupportedLink)
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(unsupportedLink)
  if (location.protocol === 'https:' && url.protocol === 'http:') {
    throw new Error('Для этой комнаты нужна защищённая ссылка HTTPS.')
  }
  url.hash = ''
  const source = { kind: 'url', url: url.href } as const
  if (/\.m3u8$/i.test(url.pathname)) return { ...source, hls: true }
  if (/\.(mp4|webm|mov|m4v|ogv|mkv|avi|3gp|mpeg|mpg)$/i.test(url.pathname)) return source
  try {
    await probe(url.href, signal)
  } catch (error) {
    if (!signal.aborted && await playlist(url.href, signal)) return { ...source, hls: true }
    throw error
  }
  return source
}
