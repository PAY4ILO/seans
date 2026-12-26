import { useEffect, useRef, useState } from 'react'
import { ArrowRight, FileVideo, FolderOpen, Link2, LoaderCircle } from 'lucide-react'
import type { Media, Source } from '../shared/protocol'
import { Dialog } from './common'
import { request, socket } from './connection'
import { fileLength, videoLink } from './mediaSource'

export { fileLength }
export const formats = 'video/*,.mp4,.webm,.m4v,.mkv,.mov,.ogv,.avi,.3gp,.mpg,.mpeg'

type Props = {
  close: () => void
  onSource: (media: Media, file?: File) => void
}
export function SourceDialog({ close, onSource }: Props) {
  const [mode, setMode] = useState<'url' | 'local'>('url')
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const controller = useRef(new AbortController())
  useEffect(() => {
    const active = controller.current = new AbortController()
    return () => active.abort()
  }, [])

  async function add(file?: File) {
    if (busy || !socket.connected) return
    setBusy(true)
    setError('')
    try {
      const source: Source = file
        ? { kind: 'local', name: file.name, duration: await fileLength(file, controller.current.signal) }
        : await videoLink(link, controller.current.signal)
      if (controller.current.signal.aborted) return
      if (!socket.connected) throw new Error('Пропала связь с комнатой. Повторите попытку после подключения.')
      const media = await request<Media>(socket.timeout(7000).emitWithAck('source', source))
      onSource(media, file)
      close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="Добавить видео" close={close}>
    <div className="switcher">
      <button disabled={busy} aria-pressed={mode === 'url'} onClick={() => {setMode('url'); setError('')}}><Link2 />По ссылке</button>
      <button disabled={busy} data-testid="local-tab" aria-pressed={mode === 'local'} onClick={() => {setMode('local'); setError('')}}><FolderOpen />С устройства</button>
    </div>
    {mode === 'url' ? <form onSubmit={e => { e.preventDefault(); void add() }}>
      <label htmlFor="video-link">Прямая ссылка на видео</label>
      <input id="video-link" className="field" data-testid="video-url" type="text" inputMode="url" maxLength={4096} disabled={busy}
        placeholder="https://example.com/video.mp4" value={link} onChange={e => setLink(e.target.value)} />
      <p>Подойдут MP4, WebM, записи HLS (.m3u8) и прямые ссылки без расширения. Для страницы с плеером выберите «Показать вкладку».</p>
      <button className="primary full" data-testid="submit-url" disabled={busy || !link.trim()}>
        {busy ? <><LoaderCircle className="spin"/>Проверяем ссылку…</> : <>Добавить видео<ArrowRight /></>}
      </button>
    </form> : <>
      <h3>У каждого своя копия</h3>
      <p>Выберите файл, который открывается в браузере у всех участников. На сервер попадут только название и длительность.</p>
      <input ref={picker} type="file" data-testid="local-file" accept={formats} hidden onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void add(file)
      }}/>
      <button className="primary full" disabled={busy} onClick={() => picker.current?.click()}>
        {busy ? <LoaderCircle className="spin"/> : <FileVideo />}Выбрать видео
      </button>
    </>}
    {error && <div role="alert" className="error">{error}</div>}
  </Dialog>
}
