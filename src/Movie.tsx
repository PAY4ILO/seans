import {useEffect, useState} from 'react'
import {Pause, Play} from 'lucide-react'
import {timeLabel} from './common'

// Keep the source private to the publisher. Only the decoded media tracks
// go to peers, never a file path, a device capture or the original bytes.
export function fileSource(file: File) {
  const el = document.createElement('video') as HTMLVideoElement & {captureStream?: () => MediaStream}
  if (!el.captureStream) throw Error('Для показа файла обновите WebView2 или Chrome.')
  const url = URL.createObjectURL(file)
  el.playsInline = true
  el.src = url
  const close = () => {
    el.onended = el.onerror = null
    el.pause()
    el.removeAttribute('src')
    el.load()
    URL.revokeObjectURL(url)
  }
  const open = async () => {
    // Start under the file picker's user gesture, then wait on the first
    // frame so the presenter can start once everyone has joined.
    el.muted = true
    try { await el.play() } catch { throw Error('Не удалось открыть видео. Выберите MP4 или WebM с поддерживаемыми кодеками.') }
    if (!el.videoWidth || !Number.isFinite(el.duration)) throw Error('Нужен видеофайл с известной длительностью.')
    const stream = el.captureStream!()
    el.pause()
    el.currentTime = 0
    el.muted = false
    return stream
  }
  return {el, open, close}
}

export function MovieControls({source}: {source: HTMLVideoElement}) {
  const [position, setPosition] = useState(source.currentTime)
  const [paused, setPaused] = useState(source.paused)
  useEffect(() => {
    const refresh = () => {setPosition(source.currentTime); setPaused(source.paused)}
    const events = ['play','pause','timeupdate','seeked']
    events.forEach(name => source.addEventListener(name, refresh))
    refresh()
    return () => events.forEach(name => source.removeEventListener(name, refresh))
  }, [source])
  return <div className="movie-controls">
    <button className="primary" data-testid="movie-toggle" onClick={() => {
      if (source.paused) void source.play().catch(()=>source.onerror?.call(source, new Event('error')))
      else source.pause()
    }}>{paused ? <Play/> : <Pause/>}{paused ? 'Запустить фильм' : 'Пауза'}</button>
    <span>{timeLabel(position)}</span>
    <input type="range" aria-label="Позиция трансляции фильма" value={position} min={0} max={source.duration}
      step={0.1} onChange={event=>{source.currentTime = Number(event.target.value); setPosition(source.currentTime)}}/>
    <span>{timeLabel(source.duration)}</span>
  </div>
}
