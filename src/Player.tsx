import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { TabShare } from './useTabShare'
import { androidApp, androidDownload, mobile } from './androidCapture'
import { Dialog } from './common'
import { Monitor } from 'lucide-react'
import { MonitorUp, AlertCircle, Captions, Check, Clapperboard, FileVideo, FolderOpen, LoaderCircle,
  Maximize, Minimize, Pause, Play, Plus, RefreshCw, Replace, TimerReset, Volume1, Volume2, VolumeX, X } from 'lucide-react'
import type { Action, Media, Room } from '../shared/protocol'
import { request, socket } from './connection'
import { timeLabel, type Notice } from './common'
import { formats, SourceDialog, fileLength } from './SourceDialog'
import { usePlayback } from './usePlayback'

type Props = { room: Room; host: boolean; connected: boolean; notify: Notice; allowed:boolean; share:TabShare }
const fill = (percent: number) => ({ '--progress': percent + '%' } as CSSProperties)

export function Player({ room, host, connected, notify, allowed, share }: Props) {
  const { player } = room
  const { media, playing } = player
  const [dialog, setDialog] = useState(false)
  const [chooseScreen, setChooseScreen] = useState(false)
  const [copy, setCopy] = useState<{ id: string; file: File } | null>(null)
  const [volume, setVolume] = useState(0.8)
  const [muted, setMuted] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [position, setPosition] = useState(0)
  const [scrub, setScrub] = useState<number | null>(null)
  const [caption, setCaption] = useState('')
  const [subMenu, setSubMenu] = useState(false)
  const [idle, setIdle] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const vtt = useRef<HTMLInputElement>(null)
  const cursorTimer = useRef<number>(0)
  const subtitleUrl = useRef('')
  const readFile = useRef<AbortController | null>(null)
  const local = copy && copy.id === media?.id ? copy.file : null
  const { duration, align, blocked, loading, error, retry } = usePlayback(video, player, local, connected, notify)
  const ready = connected && Boolean(duration) && !error
  const control = ready && allowed
  const needFile = media?.kind === 'local' && !local
  const reference = media?.duration || duration
  const mismatched = room.members.filter(m => media?.kind === 'local' && m.duration && Math.abs(m.duration - reference) > 2)
  const hostName = room.members.find(m => m.id === room.hostId)?.name

  function onSource(media: Media, file?: File) {
    setCopy(file ? { id: media.id, file } : null)
  }
  async function openLocal(file: File) {
    if (!media) return
    readFile.current?.abort()
    const ctl = new AbortController()
    readFile.current = ctl
    try {
      await fileLength(file, ctl.signal)
      if (!ctl.signal.aborted) onSource(media, file)
    } catch (e) { if (!ctl.signal.aborted) notify((e as Error).message) }
  }
  function command(action: 'play' | 'pause' | 'seek', time = 0) {
    if (!control || !media || !socket.connected || (action==='seek'&&!host)) return
    const input: Action = action === 'seek'
      ? { mediaId: media.id, action, position: Math.max(0, Math.min(time, reference)) }
      : { mediaId: media.id, action }
    void request(socket.timeout(5000).emitWithAck('control', input)).catch(err => notify(err.message))
  }
  function playPause() {
    if (blocked) align(true)
    else command(playing ? 'pause' : 'play')
  }
  function resetSubs() {
    if (subtitleUrl.current) URL.revokeObjectURL(subtitleUrl.current)
    subtitleUrl.current = ''
    setCaption('')
    setSubMenu(false)
  }
  async function addSubs(file: File) {
    if (!/\.vtt$/i.test(file.name) || file.size > 5_000_000 || !/^WEBVTT(?:\s|$)/.test(await file.slice(0, 64).text())) {
      notify('Выберите субтитры в формате WebVTT (.vtt) до 5 МБ.')
      return
    }
    resetSubs()
    subtitleUrl.current = URL.createObjectURL(new Blob([file], { type: 'text/vtt' }))
    setCaption(file.name)
  }
  function activity() {
    setIdle(false)
    clearTimeout(cursorTimer.current)
    cursorTimer.current = window.setTimeout(() => setIdle(true), 2800)
  }
  async function expand() {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (fullscreen) setFullscreen(false)
    else if (stage.current?.requestFullscreen) {
      try { await stage.current.requestFullscreen() } catch { setFullscreen(true) }
    } else setFullscreen(true)
  }
  useEffect(() => {
    const change = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', change)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      clearTimeout(cursorTimer.current)
    }
  }, [])
  useEffect(() => {
    if (!host || !connected) setDialog(false)
  }, [host, connected])
  useEffect(() => {
    resetSubs()
    setScrub(null)
    setPosition(0)
    setCopy(prev => prev?.id === media?.id ? prev : null)
    return () => {
      readFile.current?.abort()
      if (subtitleUrl.current) URL.revokeObjectURL(subtitleUrl.current)
    }
  }, [media?.id])
  useEffect(() => {
    if (video.current) {
      video.current.volume = volume
      video.current.muted = muted
    }
  }, [volume, muted])
  useEffect(() => {
    if (playing) activity()
  }, [playing])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (subMenu) setSubMenu(false)
        else if (!document.fullscreenElement) setFullscreen(false)
      }
      if (!media || e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLButtonElement || document.querySelector('dialog[open]')) return
      if (e.code === 'Space' && (control || blocked)) playPause()
      else if (e.key === 'ArrowLeft' && control) command('seek', position - 10)
      else if (e.key === 'ArrowRight' && control) command('seek', position + 10)
      else if (e.code === 'KeyF') void expand()
      else return
      activity()
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const hide = connected && playing && idle && !subMenu && !blocked && !error && scrub === null
  const max = reference || 1
  const time = Math.min(scrub ?? position, max)
  const openCopy = () => fileInput.current?.click()
  const add = <button data-testid="add-video" disabled={!connected} className={media ? 'secondary' : 'primary'}
    onClick={() => setDialog(true)}>{media ? <Replace /> : <Plus />}{media ? 'Сменить видео' : 'Добавить видео'}</button>
  const cast = <>
    {!mobile && <button data-testid="share-tab" className="secondary" disabled={!connected||share.pending}
      title="Включите звук вкладки. Если прямая связь недоступна, показ пойдёт через сервер без записи." onClick={share.start}>
      <MonitorUp/><span>{share.pending&&!share.screen?'Выберите вкладку…':'Показать вкладку'}</span></button>}
    {(!mobile || androidApp || /Android/.test(navigator.userAgent)) && <button data-testid="share-screen" className="secondary"
      disabled={!connected||share.pending} title="Показать экран или окно" onClick={()=>setChooseScreen(true)}>
      <Monitor/><span>{mobile?'Показать экран':'Экран'}</span></button>}
  </>
  const catchUp = <button className="secondary" data-testid="catch-up" disabled={!ready}
    title="Перейти к текущей позиции комнаты" onClick={() => {
      align(true)
      notify('Позиция синхронизирована')
    }}><TimerReset />Догнать</button>
  return <>
    <div className={'stage' + (fullscreen ? ' fullscreen' : '') + (hide ? ' idle' : '')}
      ref={stage} onPointerMove={activity} onPointerDown={activity} onFocus={activity}>
      <video ref={video} preload="auto" playsInline disablePictureInPicture disableRemotePlayback
        onTimeUpdate={e => setPosition(e.currentTarget.currentTime)}
        onClick={e => {
          if (subMenu) setSubMenu(false)
          else if (allowed || blocked) {
            if (e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === 'touch' && playing) return
            playPause()
          }
        }}
        className={control ? 'interactive' : ''}>
        {caption && <track key={subtitleUrl.current} kind="subtitles" label={caption} default
          src={subtitleUrl.current} onLoad={e => { e.currentTarget.track.mode = 'showing' }}
          onError={() => { resetSubs(); notify('Не удалось прочитать субтитры.') }} />}
      </video>
      {!media ? <div className="stage-empty">
        <div className="projector"><Clapperboard /></div>
        <h2>{host ? 'Что посмотрим?' : 'Ждём видео'}</h2>
        <p>{host ? (mobile ? 'Добавьте ссылку на видео или выберите файл на телефоне.' : 'Добавьте видео или покажите вкладку, окно или весь экран.') :
          hostName ? 'Ведущий ' + hostName + ' скоро добавит видео.' : 'Ждём возвращения ведущего.'}</p>
        {host && <div className="sources">{add}{cast}</div>}
      </div> : needFile ? <div className="stage-empty">
        <div className="projector"><FileVideo /></div><h2>У каждого своя копия</h2>
        <p>Откройте у себя файл «{media.name}» · {timeLabel(reference)}</p>
        <button className="primary" onClick={openCopy}><FolderOpen />Выбрать файл</button>
      </div> : error ? <div className="stage-overlay" role="alert">
        <AlertCircle /><p>{error}</p>
        <button className="secondary" onClick={retry}><RefreshCw />Повторить</button>
      </div> : blocked ? <div className="stage-overlay">
        <button className="primary" data-testid="start-viewing" onClick={() => align(true)}><Play />Начать просмотр</button>
      </div> : loading ? <div className="stage-overlay"><LoaderCircle className="spin" aria-label="Загрузка видео" /></div>
        : !playing && control && <button className="center-play" aria-label="Воспроизвести видео" onClick={playPause}>
          <Play fill="currentColor" />
        </button>}
      {media && !needFile && !error && <div className="controls">
        <input className="seek" type="range" data-testid="seek" aria-label="Позиция просмотра" min="0" max={max}
          step="0.05" value={time} style={fill(time * 100 / max)} disabled={!control||!host}
          onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); setScrub(time) }}
          onPointerUp={e => { command('seek', Number(e.currentTarget.value)); setScrub(null) }}
          onPointerCancel={() => setScrub(null)}
          onChange={e => { if (scrub !== null) setScrub(Number(e.target.value)); else command('seek', Number(e.target.value)) }} />
        <div className="control-line">
          <button className="icon" data-testid="play-toggle" disabled={!control}
            title={!allowed ? 'Плеером управляет ведущий' : playing ? 'Пауза' : 'Воспроизвести'}
            onClick={playPause}>{playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}</button>
          <button className="icon" title={muted || !volume ? 'Включить звук' : 'Выключить звук'}
            onClick={() => { if (!volume) setVolume(0.8); setMuted(!volume ? false : !muted) }}>
            {muted || volume === 0 ? <VolumeX /> : volume < 0.45 ? <Volume1 /> : <Volume2 />}
          </button>
          <input aria-label="Громкость" type="range" className="volume" min="0" max="1" step="0.01"
            style={fill((muted ? 0 : volume) * 100)} value={muted ? 0 : volume}
            onChange={e => {setVolume(Number(e.target.value)); setMuted(false)}} />
          <span className="time">{timeLabel(time)} <span>/ {timeLabel(reference)}</span></span>
          {fullscreen && <button className="icon" title="Догнать" onClick={() => align(true)}><TimerReset /></button>}
          <button className={'icon' + (caption ? ' active' : '')} title="Субтитры" onClick={() => setSubMenu(!subMenu)}><Captions /></button>
          <button className="icon" title={fullscreen ? 'Свернуть' : 'Во весь экран'} onClick={expand}>
            {fullscreen ? <Minimize /> : <Maximize />}
          </button>
        </div>
        {subMenu && <div className="subs">
          <div><strong>Мои субтитры</strong><button className="icon" aria-label="Закрыть" onClick={() => setSubMenu(false)}><X /></button></div>
          {caption && <><div><Check /><span className="truncate">{caption}</span></div>
            <button onClick={resetSubs}>Отключить</button></>}
          <button onClick={() => vtt.current?.click()}><Plus />Загрузить .vtt</button>
        </div>}
        <input hidden ref={vtt} type="file" accept=".vtt,text/vtt" onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void addSubs(file)
        }}/>
      </div>}
      {fullscreen && (needFile || error || !media) && <button className="icon close-full" title="Свернуть" onClick={expand}><Minimize /></button>}
    </div>
    {media?.kind === 'local' && !dialog && <input hidden type="file" ref={fileInput} data-testid="local-file" accept={formats}
      onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void openLocal(file)
      }}/>}
    {media && <div className="media-bar">
      <div className="media-name"><FileVideo /><span className="truncate" title={media.name}>{media.name}</span></div>
      <div className="media-actions">
        {media.kind === 'local' && !needFile && <button className="secondary" title="Выбрать другую копию на этом устройстве" onClick={openCopy}><FolderOpen /><span>Моя копия</span></button>}
        {catchUp}
        {host && cast}
        {host && add}
      </div>
    </div>}
    {mismatched.length > 0 && <div role="status" data-testid="mismatch" className="warning">
      <AlertCircle /><span>Длительность отличается больше чем на 2 секунды у {mismatched.map(m => m.name + ' (' + timeLabel(m.duration!) + ')').join(', ')}. Проверьте копии файла.</span>
    </div>}
    {dialog && <SourceDialog close={() => setDialog(false)} onSource={onSource} />}
    {chooseScreen && host && <Dialog title="Показать экран" close={()=>setChooseScreen(false)}>
      {mobile && !androidApp ? <>
        <p>Для показа экрана телефона откройте комнату в приложении «Сеанс» для Android 10 или новее. В браузере телефона можно смотреть и общаться.</p>
        <a className="primary full zip" href={androidDownload}>Скачать APK для Android</a>
      </> : <>
        <p>{androidApp ? 'Подтвердите показ в системном окне Android. Приложения могут запрещать передачу звука или изображения.' :
          'Выберите окно или весь экран. Для звука на Windows выберите весь экран и включите передачу системного аудио.'}</p>
        <p>Зрители могут увидеть уведомления и услышать другие приложения. Закройте всё личное. Если прямая связь недоступна, показ пойдёт через сервер без записи.</p>
        <button data-testid="confirm-screen" className="primary full" onClick={()=>{setChooseScreen(false);void share.startScreen()}}>
          <Monitor/>Выбрать экран
        </button>
      </>}
    </Dialog>}
  </>
}
