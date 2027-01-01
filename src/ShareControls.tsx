import { useRef, useEffect, useState, type RefObject } from 'react'
import { Film, Monitor, MonitorUp, Signal, SlidersHorizontal, Square } from 'lucide-react'
import { androidApp, androidDownload, mobile } from './androidCapture'
import { desktop } from './routes'
import { Dialog } from './common'
import { heights, type Quality } from './shareQuality'
import type { TabShare } from './useTabShare'
import './share.css'

export function ShareSettings({share}: { share: TabShare }) {
  if (mobile && !androidApp) return null
  const { quality, changeQuality } = share
  const disabled = share.pending || (androidApp && !!share.own)
  return <div className="cast-settings">
    <span><SlidersHorizontal/>Качество показа</span>
    <select aria-label="Разрешение показа" data-testid="share-quality" value={quality.height} disabled={disabled}
      onChange={e => changeQuality({ ...quality, height: Number(e.target.value) as Quality['height'] })}>
      {heights.map(h => <option key={h} value={h}>{h}p</option>)}
    </select>
    <select aria-label="Частота кадров" data-testid="share-fps" value={quality.fps} disabled={disabled}
      onChange={e => changeQuality({ ...quality, fps: Number(e.target.value) as Quality['fps'] })}>
      <option value={30}>30 FPS</option><option value={60}>60 FPS</option>
    </select>
    <label title="При потере пакетов WebRTC снизит качество для конкретного зрителя и восстановит его, когда связь улучшится.">
      <input type="checkbox" data-testid="share-auto" checked={quality.auto} disabled={disabled}
        onChange={e => changeQuality({ ...quality, auto: e.target.checked })}/>Автоподстройка
    </label>
    {androidApp && <small>Это верхние пределы. Реальная частота зависит от телефона. Настройте перед показом.</small>}
    {!mobile && <kbd title="Начать или завершить показ экрана">Ctrl + Shift + S</kbd>}
  </div>
}

export function ShareButtons({share, connected}: { share: TabShare; connected: boolean }) {
  const file = useRef<HTMLInputElement>(null)
  const [chooseScreen, setChooseScreen] = useState(false)
  useEffect(() => {
    if (!connected || mobile) return
    function shortcut() {
      if (share.own) share.stop()
      else if (!share.pending && !document.querySelector('dialog[open]')) setChooseScreen(true)
    }
    function key(e: KeyboardEvent) {
      if (e.repeat || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || e.code !== 'KeyS') return
      e.preventDefault()
      shortcut()
    }
    window.addEventListener('keydown', key)
    window.addEventListener('seans:share', shortcut)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('seans:share', shortcut)
    }
  }, [connected, share])
  if (share.own) return <button className="danger" data-testid="share-stop" onClick={share.stop}
    title="Завершить свой показ · Ctrl+Shift+S"><Square size={16}/>Завершить показ</button>
  return <>
    {!mobile && 'captureStream' in HTMLVideoElement.prototype && <>
      <input hidden type="file" data-testid="movie-file" ref={file} accept="video/mp4,video/webm,.mp4,.webm" onChange={event=>{
        const movie = event.target.files?.[0]
        event.target.value = ''
        if (movie) void share.startMovie(movie)
      }}/>
      <button className="secondary" data-testid="show-movie" disabled={!connected || share.pending}
        title="Передать видео и звук из файла. Зрителям не нужна своя копия." onClick={()=>file.current?.click()}>
        <Film/><span>Показать файл</span>
      </button>
    </>}
    {!mobile && !desktop && <button data-testid="share-tab" className="secondary" disabled={!connected || share.pending}
      title="Включите звук вкладки. Если прямая связь недоступна, показ пойдёт через узел комнаты без записи." onClick={share.start}>
      <MonitorUp/><span>{share.pending && !share.screen ? 'Выберите вкладку…' : 'Показать вкладку'}</span></button>}
    {(!mobile || androidApp || /Android/.test(navigator.userAgent)) && <button data-testid="share-screen" className="secondary"
      disabled={!connected || share.pending} title="Показать экран или окно · Ctrl+Shift+S" onClick={() => setChooseScreen(true)}>
      <Monitor/><span>{mobile ? 'Показать экран' : 'Экран'}</span></button>}
    {chooseScreen && <Dialog title="Показать экран" close={() => setChooseScreen(false)}>
      {mobile && !androidApp ? <>
        <p>Для показа экрана телефона откройте комнату в приложении «Сеанс» для Android 10 или новее. В браузере телефона можно смотреть и общаться.</p>
        <a className="primary full zip" href={androidDownload}>Скачать APK для Android</a>
      </> : <>
        <p>{androidApp ? 'Подтвердите показ в системном окне Android. Приложения могут запрещать передачу звука или изображения.' :
          'Выберите окно или весь экран. Для звука на Windows выберите весь экран и включите передачу системного аудио.'}</p>
        <p>Зрители могут увидеть уведомления и услышать другие приложения. Закройте всё личное. Если прямая связь недоступна, показ пойдёт через узел комнаты без записи.</p>
        <button data-testid="confirm-screen" className="primary full" onClick={() => { setChooseScreen(false); void share.startScreen() }}>
          <Monitor/>Выбрать экран
        </button>
      </>}
    </Dialog>}
  </>
}

export function ShareStats({share, video}: {share: TabShare; video: RefObject<HTMLVideoElement | null>}) {
  const [fps, setFps] = useState<number>()
  useEffect(() => {
    setFps(undefined)
    const el = video.current
    if (!el?.getVideoPlaybackQuality || !(share.stream || share.relayURL)) return
    function count() {
      const q = el!.getVideoPlaybackQuality()
      return q.totalVideoFrames - q.droppedVideoFrames
    }
    let frames = count(), time = performance.now()
    const timer = setInterval(() => {
      const current = count(), now = performance.now()
      setFps(Math.max(0, Math.round((current - frames) * 1000 / (now - time))))
      frames = current
      time = now
    }, 2000)
    return () => clearInterval(timer)
  }, [video, share.stream, share.relayURL])
  const { rtt, loss, route, height, fps: networkFps } = share.network ?? {}
  const rating = rtt === undefined && loss === undefined ? '' :
    (rtt ?? 0) > 300 || (loss ?? 0) > .05 ? 'Слабая связь' :
    (rtt ?? 0) > 150 || (loss ?? 0) > .02 ? 'Средняя связь' : 'Хорошая связь'
  const rate = networkFps === undefined ? fps : Math.round(networkFps)
  const size = height || video.current?.videoHeight
  return <div className="cast-stats" data-testid="share-stats"
    title={share.preview ? 'Для WebRTC показаны данные зрителя с наибольшими потерями и задержкой' :
      share.viaServer ? 'Время ответа узла комнаты, без учёта буфера проигрывателя' : 'Время ответа и потеря пакетов видео'}>
    {rating && <strong data-rating={rating}><Signal/>{rating}</strong>}
    {route && <span>{route}</span>}
    {rtt !== undefined && <span>{rtt} мс</span>}
    {loss !== undefined && <span>Потери {(loss * 100).toFixed(1)}%</span>}
    {!!size && <span>{size}p</span>}
    {rate !== undefined && <span>{rate} FPS</span>}
  </div>
}
