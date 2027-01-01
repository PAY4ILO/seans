import { DeviceButton } from './Devices'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, CircleHelp, Dices, Headphones, Link2, LockKeyhole, Settings2, Bookmark, MessageCircle, Plus, Radio, RefreshCw, UsersRound, X } from 'lucide-react'
import '@fontsource-variable/manrope'
import { useSession } from './connection'
import { direct, home, desktop, packaged, roomPath } from './routes'
import { AVATARS } from '../shared/protocol'
import { readProfile, saveProfile, library, forget, ownerKey } from './library'
import { Brand, Dialog } from './common'
import { WatchRoom } from './WatchRoom'
import { Install } from './Screen'
import { InstallApp } from './InstallApp'
import { androidApp, mobile } from './androidCapture'
import './style.css'
import './room.css'
import './landing.css'
import './programme.css'

const names = ['Орион', 'Комета', 'Кинолис', 'Плюша', 'Луна', 'Спутник', 'Шелест', 'Маяк', 'Космо', 'Марс', 'Вега', 'Соня', 'Пломбир']

function Help({ close }: { close: () => void }) {
  return <Dialog title="Как это работает?" close={close}>
    <div className="help-row"><UsersRound /><div><h3>Создайте комнату</h3>
      <p>Задайте ник и поделитесь ссылкой с друзьями. Создатель держит комнату открытой во время просмотра. Постоянную комнату можно запустить снова на том же устройстве.</p></div></div>
    <div className="help-row"><Link2 /><div><h3>Добавьте видео</h3>
      <p>«Показать файл» передаёт фильм со звуком с вашего компьютера. Для синхронного просмотра без трансляции выберите «Добавить видео» и вставьте прямую ссылку или откройте одинаковые файлы. В «Очереди» можно голосовать за следующую серию и включить проверку готовности.</p></div></div>
    <div className="help-row"><Headphones /><div><h3>Смотрите и общайтесь</h3>
      <p>Ведущий запускает видео для всей комнаты. Пишите в чат или войдите в голос. Для микрофона нажмите Ctrl + Shift + M, для демонстрации — Ctrl + Shift + S.</p></div></div>
    {direct && <p>Комната работает напрямую по WebRTC. Для поиска собеседников используются публичные узлы Nostr и STUN. Участники могут видеть сетевые адреса друг друга. Передавайте ссылку только друзьям.</p>}
    <button className="primary full" onClick={close}>Понятно</button>
  </Dialog>
}
function App() {
  const { session, connected, pending, error, linkId, enter, leave } = useSession()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!pending) { setSlow(false); return }
    const timer = window.setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(timer)
  }, [pending])
  const [help, setHelp] = useState(false)
  const [install,setInstall]=useState(false)
  const [paste,setPaste]=useState(false)
  const [invalid,setInvalid]=useState(false)
  const [name, setName] = useState(() => readProfile().name)
  const [avatar, setAvatar] = useState(() => readProfile().avatar)
  const [avatarPicker,setAvatarPicker] = useState(false)
  const [settings,setSettings] = useState(false)
  const [title,setTitle] = useState('')
  const [password,setPassword] = useState('')
  const [persistent,setPersistent] = useState(false)
  const [rooms,setRooms] = useState(library)
  const [showRooms,setShowRooms] = useState(false)
  const reopening = direct && !!ownerKey(linkId)
  const field = useRef<HTMLInputElement>(null)
  const [missing, setMissing] = useState(false)
  function randomName() {
    const list = names.filter(n => n !== name)
    setName(list[Math.floor(Math.random() * list.length)])
    setMissing(false)
    field.current?.focus()
  }
  if (session) return <WatchRoom session={session} connected={connected} leave={leave} />
  return <div className="landing">
    <header className="welcome-nav">
      <Brand />
      {!mobile && !packaged && <button className="install-open" onClick={()=>setInstall(true)}>Установить расширение</button>}
      {desktop && <DeviceButton/>}
      <InstallApp />
      <button className="help-button how-it-works" onClick={() => setHelp(true)} aria-label="Как это работает?">
        <CircleHelp /><span>Как это работает?</span>
      </button>
    </header>
    <main className="intro">
      <h1>{linkId ? 'Вас ждут' : 'Смотрите'}<br />
        <span>{linkId ? 'в комнате' : 'вместе'}
          <svg className="glints" viewBox="0 0 56 60" aria-hidden="true" fill="currentColor">
            <path d="M20 12C18 31 16 33 1 36c15 3 17 5 19 23 3-18 5-20 20-23C25 33 23 31 20 12Z"/>
            <path d="M43 0C41.5 10 41 11 32 13c9 2 9.5 3 11 13 1-10 2-11 11-13C45 11 44 10 43 0Z"/>
          </svg>
        </span>
      </h1>
      <p className="lead">{reopening ? 'Откройте свою комнату, чтобы друзья смогли подключиться по прежней ссылке.' : linkId ? 'Введите ник, чтобы присоединиться к совместному просмотру.' :
        'Создайте комнату, пригласите друзей по ссылке и смотрите видео синхронно.'}</p>
      <form className="join-form" onSubmit={e => {
        e.preventDefault()
        if (!name.trim()) { setMissing(true); field.current?.focus(); return }
        saveProfile(name.trim(), avatar)
        void enter({name:name.trim(),avatar, password, ...(linkId ? {} : {title:title.trim(), persistent})})
      }}>
        <div className="name-field">
          <button type="button" className="avatar-pick" aria-label="Выбрать аватар" title="Выбрать аватар" onClick={()=>setAvatarPicker(true)}>{avatar}</button>
          <input data-testid="nickname" placeholder="Ваш ник" aria-label="Ваш ник" autoComplete="username" ref={field}
            value={name} maxLength={24} onChange={e => { setName(e.target.value); setMissing(false) }} />
          <button className="icon" type="button" title="Случайный ник" onClick={randomName}><Dices /></button>
        </div>
        {!linkId && <button className="room-options" type="button" onClick={()=>setSettings(true)}>
          <Settings2/><span className="truncate">{title.trim() || (persistent?'Постоянная комната':'Настроить комнату')}</span>
          {password.length>0 && <LockKeyhole/>}
        </button>}
        {linkId && !reopening && <input className="field enter-password" type="password" maxLength={128}
          autoComplete="current-password" placeholder="Пароль, если нужен" aria-label="Пароль комнаты" value={password}
          onChange={e=>setPassword(e.target.value)}/>}
        <button data-testid="enter" className="primary full" disabled={pending}>
          {pending ? <><RefreshCw className="spin" />Подключаемся…</> : linkId ? <>Войти в комнату<ArrowRight /></> : <><Plus />Создать комнату</>}
        </button>
        {pending && slow && <div role="status">Ищем создателя. Убедитесь, что у него открыта эта комната.</div>}
        {(missing || error) && <div className="error" role="alert">{missing ? 'Введите ник или нажмите на кубики.' : error}</div>}
        {linkId && <a className="back-home" href={home}>{error ? 'Создать свою комнату' : <><X />Отменить</>}</a>}
        {!linkId && !pending && <button type="button" className="back-home" onClick={()=>{setInvalid(false);setPaste(true)}}>
          <Link2 size={16}/>Войти по ссылке
        </button>}
        {!linkId && !pending && rooms.length>0 && <button type="button" className="back-home" onClick={()=>setShowRooms(true)}>
          <Bookmark/>Мои комнаты · {rooms.length}
        </button>}
      </form>
    </main>
    <footer className="benefits">
      <span><Radio />Синхронный просмотр</span>
      <span><MessageCircle />Чат и голос</span>
      <span><UsersRound />Без регистрации</span>
    </footer>
    {avatarPicker && <Dialog title="Выберите аватар" close={()=>setAvatarPicker(false)}>
      <div className="avatar-grid">{AVATARS.map(a=><button key={a} aria-pressed={avatar===a}
        onClick={()=>{setAvatar(a);setAvatarPicker(false)}}>{a}</button>)}</div>
    </Dialog>}
    {settings && <Dialog title="Настройки комнаты" close={()=>setSettings(false)}>
      <form className="room-settings" onSubmit={e=>{e.preventDefault();setSettings(false)}}>
        <label>Название<input className="field" maxLength={48} value={title} onChange={e=>setTitle(e.target.value)}
          placeholder="Например, Кино по пятницам"/></label>
        <label>Пароль<input type="password" className="field" autoComplete="new-password" minLength={4} maxLength={128} value={password}
          onChange={e=>setPassword(e.target.value)} placeholder="По желанию, от 4 символов"/></label>
        <label className="grant">Постоянная комната<input type="checkbox" checked={persistent} onChange={e=>setPersistent(e.target.checked)}/></label>
        <p>В постоянной комнате сохраняются ссылка, очередь и позиция видео. {direct && 'Для встречи откройте её на этом устройстве. Очистка данных приложения удалит комнату.'}</p>
        <button className="primary full">Готово</button>
      </form>
    </Dialog>}
    {showRooms && <Dialog title="Мои комнаты" close={()=>setShowRooms(false)}>
      {rooms.map(item=><div key={item.id} className="saved-room">
        <a href={roomPath(item.id)}><span className="truncate">{item.title}</span>{item.protected && <LockKeyhole/>}
          <small>{item.owner?'Открыть для друзей':'Войти'}</small></a>
        <button className="icon" title="Скрыть из списка" onClick={()=>{forget(item.id);setRooms(library())}}><X/></button>
      </div>)}
      {!rooms.length && <p>Нет сохранённых комнат.</p>}
    </Dialog>}
    {help && <Help close={() => setHelp(false)} />}
    {install && <Install close={()=>setInstall(false)} />}
    {paste && <Dialog title="Войти по ссылке" close={()=>setPaste(false)}>
      <form className="invite-form" onSubmit={e=>{
        e.preventDefault()
        try {
          const url = new URL(String(new FormData(e.currentTarget).get('link')).trim())
          if (![location.origin, 'https://pay4ilo.github.io'].includes(url.origin)) throw Error()
          const id = url.pathname.match(/^\/room\/([\w-]{22})\/?$/)?.[1] ?? url.searchParams.get('room')
          if (!id || !/^[\w-]{22}$/.test(id)) throw Error()
          location.assign(roomPath(id))
        } catch { setInvalid(true) }
      }}>
        <p>Вставьте приглашение из чата, чтобы открыть комнату {androidApp?'в приложении':'здесь'}.</p>
        <input type="text" name="link" className="field" placeholder="Ссылка на комнату" required autoFocus/>
        {invalid&&<div role="alert" className="error">Проверьте ссылку на комнату «Сеанс».</div>}
        <button className="primary full">Открыть комнату</button>
      </form>
    </Dialog>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
