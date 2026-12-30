import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Check, Crop, Expand, Maximize, Minimize, RectangleHorizontal, Shrink, X } from 'lucide-react'
import type { Notice } from './common'
import { androidApp, androidPip } from './androidCapture'

const windowsApp = navigator.userAgent.includes('SeansWindows/')
function nativePip() {
  if (androidApp) return androidPip()
  const bridge = (window as Window & { chrome?: { webview?: { postMessage: (command: string) => void } } }).chrome?.webview
  bridge?.postMessage('pip:video')
}

export function useFloatView(video: RefObject<HTMLVideoElement | null>, notify: Notice) {
  const [floating, setFloating] = useState(false)
  const native = windowsApp || androidApp
  const supported = native || document.pictureInPictureEnabled
  useEffect(() => {
    const el = video.current
    let active = false
    function sync() { setFloating(document.pictureInPictureElement === el) }
    function changed(e: Event) {
      active = (e as CustomEvent).detail === true
      document.body.classList.toggle('native-pip', active)
      setFloating(active)
    }
    function escape(e: KeyboardEvent) {
      if (active && windowsApp && e.key === 'Escape') nativePip()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('seans:pip', changed)
    el?.addEventListener('enterpictureinpicture', sync)
    el?.addEventListener('leavepictureinpicture', sync)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('seans:pip', changed)
      el?.removeEventListener('enterpictureinpicture', sync)
      el?.removeEventListener('leavepictureinpicture', sync)
      document.body.classList.remove('native-pip')
      if (active && windowsApp) nativePip()
      if (el && document.pictureInPictureElement === el) void document.exitPictureInPicture().catch(() => {})
    }
  }, [video])
  async function toggle() {
    if (native) return nativePip()
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await video.current?.requestPictureInPicture()
    } catch { notify('Браузер не разрешил режим «Картинка в картинке».') }
  }
  return { supported, floating, toggle }
}

const fits = [
  { value: 'contain', label: 'Вписать', hint: 'Кадр целиком', Icon: Shrink },
  { value: 'cover', label: 'Заполнить', hint: 'Обрезать края', Icon: Crop },
  { value: 'fill', label: 'Растянуть', hint: 'По ширине и высоте', Icon: Expand },
] as const
export type Fit = (typeof fits)[number]['value']
export function useFit() {
  const [fit, setFit] = useState<Fit>(() => {
    try {
      const saved = localStorage.getItem('seans:screen-fit')
      return fits.find(f => f.value === saved)?.value || 'contain'
    } catch { return 'contain' }
  })
  return { fit, changeFit: (value: Fit) => {
    setFit(value)
    try { localStorage.setItem('seans:screen-fit', value) } catch { /* session only */ }
  } }
}

// Keep one socket, one decoder for the server stream and one audio output.
// The popup is a local view of the existing participant, never a room invite.
export function useScreenWindow(notify: Notice) {
  const [popup, setPopup] = useState<Window | null>(null)
  function show() {
    if (popup && !popup.closed) { popup.focus(); return }
    const width = Math.min(1080, Math.round(screen.availWidth * 0.8))
    const height = Math.min(Math.round(width * 9 / 16), Math.round(screen.availHeight * 0.8))
    const win = window.open('', '_blank', 'popup=yes,resizable=yes,width=' + width + ',height=' + height)
    if (!win) {
      notify('Разрешите всплывающие окна для «Сеанса» и повторите попытку.')
      return
    }
    const doc = win.document
    doc.title = 'Демонстрация · Сеанс'
    doc.documentElement.lang = 'ru'
    doc.body.style.cssText = 'background:#000;margin:0;overflow:hidden'
    for (const sheet of document.querySelectorAll('link[rel="stylesheet"],style,link[rel="icon"]')) {
      const copy = sheet.cloneNode(true) as HTMLStyleElement | HTMLLinkElement
      if (sheet instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = sheet.href
      doc.head.append(copy)
    }
    setPopup(win)
  }
  useEffect(() => {
    if (!popup) return
    const closed = () => setPopup(null)
    const close = () => { if (!popup.closed) popup.close() }
    popup.addEventListener('pagehide', closed)
    window.addEventListener('pagehide', close)
    const check = setInterval(() => { if (popup.closed) closed() }, 750)
    return () => {
      clearInterval(check)
      window.removeEventListener('pagehide', close)
      popup.removeEventListener('pagehide', closed)
      close()
    }
  }, [popup])
  return { popup, show }
}

type CaptureElement = HTMLVideoElement & {
  captureStream?: () => MediaStream
  mozCaptureStream?: () => MediaStream
}

export function Mirror({ source, stream, relayURL, fit }: {
  source: RefObject<HTMLVideoElement | null>, stream: MediaStream | null, relayURL?: string, fit: Fit,
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [paint, setPaint] = useState(false)
  useEffect(() => {
    const player: CaptureElement | null = source.current
    const mirror = ref.current!
    const surface = canvas.current!
    const win = mirror.ownerDocument.defaultView!
    if (!player || (!stream && !relayURL)) return
    let active = true
    let captured: MediaStream | undefined
    let frame = 0
    setPaint(false)
    // Older browsers may not offer captureStream for a MediaSource URL.
    function draw() {
      if (!active || !player) return
      if (player.readyState >= 2 && player.videoWidth) {
        if (surface.width !== player.videoWidth || surface.height !== player.videoHeight) {
          surface.width = player.videoWidth
          surface.height = player.videoHeight
        }
        surface.getContext('2d')?.drawImage(player, 0, 0)
      }
      frame = win.requestAnimationFrame(draw)
    }
    function fallback() {
      if (!active || frame) return
      setPaint(true)
      draw()
    }
    function attach() {
      if (!active || !player || mirror.srcObject) return
      try {
        if (!stream) captured = (player.captureStream ?? player.mozCaptureStream)?.call(player)
        const tracks = (stream ?? captured)?.getVideoTracks()
        if (!tracks?.length) return fallback()
        mirror.muted = true
        mirror.srcObject = new MediaStream(tracks)
        void mirror.play().catch(fallback)
      } catch { fallback() }
    }
    if (stream || player.readyState >= 2) attach()
    else player.addEventListener('playing', attach, { once: true })
    return () => {
      active = false
      player.removeEventListener('playing', attach)
      win.cancelAnimationFrame(frame)
      mirror.srcObject = null
      // Only release tracks created by captureStream. The direct tracks belong
      // to WebRTC and must continue running when the viewer closes the window.
      captured?.getTracks().forEach(track => track.stop())
    }
  }, [source, stream, relayURL])
  return <>
    <video muted playsInline ref={ref} hidden={paint} style={{ objectFit: fit }}/>
    <canvas hidden={!paint} ref={canvas} style={{ objectFit: fit }}/>
  </>
}

type ViewProps = {
  children: ReactNode
  controls: ReactNode
  detached?: boolean
  fit: Fit
  changeFit: (fit: Fit) => void
}

export function LiveView({ children, controls, detached, fit, changeFit }: ViewProps) {
  const stage = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  const [menu, setMenu] = useState(false)
  const [idle, setIdle] = useState(false)
  const idleTimer = useRef(0)
  function activity() {
    setIdle(false)
    clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => setIdle(true), 2600)
  }
  async function expand() {
    const el = stage.current
    if (!el) return
    setMenu(false)
    const doc = el.ownerDocument
    if (doc.fullscreenElement) {
      try { await doc.exitFullscreen() } catch { /* user already exited */ }
    } else if (full) {
      setFull(false)
    } else {
      try { await el.requestFullscreen() }
      catch { setFull(true) } // in-app browsers without a Fullscreen API
    }
  }
  useEffect(() => {
    const el = stage.current!
    const doc = el.ownerDocument
    const sync = () => setFull(doc.fullscreenElement === el)
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(false)
        if (!doc.fullscreenElement) setFull(false)
      }
    }
    const dismiss = (event: Event) => {
      const target = event.target as Element
      if (!target.closest?.('.fit-picker')) setMenu(false)
    }
    doc.addEventListener('fullscreenchange', sync)
    doc.addEventListener('keydown', escape)
    doc.addEventListener('pointerdown', dismiss)
    activity()
    return () => {
      clearTimeout(idleTimer.current)
      doc.removeEventListener('fullscreenchange', sync)
      doc.removeEventListener('keydown', escape)
      doc.removeEventListener('pointerdown', dismiss)
    }
  }, [])
  const selected = fits.find(item => item.value === fit)!
  return <div ref={stage}
    className={'stage live' + (full ? ' fullscreen' : '') + (detached ? ' detached' : '') +
      (idle && !menu ? ' live-idle' : '')}
    onPointerMove={activity} onPointerDown={activity} onFocus={activity}
    onDoubleClick={e => {
      if ((e.target as Element).matches('video,canvas')) void expand()
    }}>
    {children}
    <div className="live-tools">
      {controls}
      <div className="fit-picker">
        <button className="fit-button" data-testid="share-fit" aria-expanded={menu}
          aria-label={'Масштаб · ' + selected.label} title="Масштаб видео" onClick={()=>setMenu(!menu)}>
          <RectangleHorizontal/><span>{selected.label}</span>
        </button>
        {menu && <div className="fit-choices" role="group" aria-label="Масштаб видео">
          {fits.map(({value, label, hint, Icon}) => <button key={value} data-testid={'fit-' + value}
            aria-pressed={fit === value} onClick={() => { changeFit(value); setMenu(false); activity() }}>
            <Icon/><span>{label}<small>{hint}</small></span>{value === fit && <Check/>}
          </button>)}
        </div>}
      </div>
      <button className="icon" data-testid="share-fullscreen" title={full?'Свернуть':'Во весь экран'}
        aria-label={full?'Свернуть':'Во весь экран'} onClick={expand}>{full?<Minimize/>:<Maximize/>}</button>
      {detached && <button className="icon" title="Вернуть в комнату" aria-label="Вернуть в комнату"
        onClick={()=>stage.current?.ownerDocument.defaultView?.close()}><X/></button>}
    </div>
  </div>
}
