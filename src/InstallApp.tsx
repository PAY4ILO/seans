import { packaged } from './routes'
import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { Dialog } from './common'
import { androidApp, androidDownload, windowsDownload } from './androidCapture'

interface InstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

if (!packaged && import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => {
    // Private browsing may disable service workers. The site still works online.
  })
}

const standalone = window.matchMedia('(display-mode: standalone)')
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const android = /Android/i.test(navigator.userAgent)

function InstallSteps() {
  if (ios) return <ol className="guide">
    <li>Откройте «Сеанс» в Safari и нажмите «Поделиться».</li>
    <li>Выберите «На экран Домой». Если есть переключатель «Открывать как веб-приложение», включите его.</li>
    <li>Нажмите «Добавить».</li>
  </ol>
  if (android) return <ol className="guide">
    <li>Откройте «Сеанс» в Chrome и нажмите ⋮ вверху справа.</li>
    <li>Выберите «Добавить на главный экран» или «Установить приложение».</li>
    <li>Подтвердите установку.</li>
  </ol>
  return <ol className="guide">
    <li>Откройте «Сеанс» в Chrome или Edge.</li>
    <li>В Chrome нажмите значок установки в адресной строке. В Edge откройте меню «…» и выберите «Приложения» → «Установить этот сайт как приложение».</li>
    <li>На Mac в Safari выберите «Файл» → «Добавить в Dock».</li>
  </ol>
}

export function InstallApp() {
  const [dialog, setDialog] = useState(false)
  const [prompt, setPrompt] = useState<InstallPrompt>()
  const [installed, setInstalled] = useState(standalone.matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true)

  useEffect(() => {
    function offer(event: Event) {
      event.preventDefault()
      setPrompt(event as InstallPrompt)
    }
    function done() {
      setDialog(false)
      setPrompt(undefined)
      setInstalled(true)
    }
    window.addEventListener('beforeinstallprompt', offer)
    window.addEventListener('appinstalled', done)
    return () => {
      window.removeEventListener('beforeinstallprompt', offer)
      window.removeEventListener('appinstalled', done)
    }
  }, [])

  async function install() {
    if (!prompt) return setDialog(true)
    setDialog(false)
    setPrompt(undefined)
    try {
      await prompt.prompt()
      if ((await prompt.userChoice).outcome === 'accepted') setInstalled(true)
    } catch { setDialog(true) }
  }

  if (installed || androidApp || packaged) return null
  return <>
    <button className="help-button install-app" data-testid="install-app" onClick={()=>setDialog(true)}
      aria-label="Установить приложение">
      <Download /><span>Установить<span className="app-label"> приложение</span></span>
    </button>
    {dialog && <Dialog title="Установить «Сеанс»" close={() => setDialog(false)}>
      {!ios && <>
        <p>В приложениях для Windows и Android интерфейс уже встроен. Для просмотра и общения нужен интернет.</p>
        {(!android && /Windows/.test(navigator.userAgent)) &&
          <a data-testid="windows-download" className="primary full zip" href={windowsDownload}><Download/>Скачать для Windows</a>}
        <a data-testid="android-download" className={(android?'primary':'secondary')+' full zip'} href={androidDownload}><Download/>Android 10+ · APK</a>
        <p>{android?'Подтвердите установку APK в Android. Защищённые приложения могут запрещать захват.':'Windows 10/11 x64 · требуется WebView2. У EXE нет подписи издателя.'}</p>
      </>}
      <h3>Веб-приложение</h3>
      {prompt ? <button className="secondary full" onClick={install}>Установить через браузер</button> : <InstallSteps />}
      {(ios || android) && <p>В браузере телефона можно смотреть и общаться. Для передачи экрана нужен APK на Android.</p>}
    </Dialog>}
  </>
}
