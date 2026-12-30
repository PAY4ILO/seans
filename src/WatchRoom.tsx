import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Link2, LogOut, LockKeyhole } from 'lucide-react'
import type { Session } from '../shared/protocol'
import { Brand, Dialog } from './common'
import { socket } from './connection'
import { Programme } from './Programme'
import { direct, inviteURL } from './routes'
import { Player } from './Player'
import { Chat, Participants, VoicePanel } from './Community'
import { useVoice } from './useVoice'
import { Install, Screen } from './Screen'
import { useTabShare } from './useTabShare'

type Props = { session: Session; connected: boolean; leave: () => void }

export function WatchRoom({ session, connected, leave }: Props) {
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const [link, setLink] = useState('')
  const [exiting, setExiting] = useState(false)
  const timeout = useRef(0)
  const copyTimer = useRef(0)
  const notify = useCallback((s: string) => {
    setNotice(s)
    clearTimeout(timeout.current)
    timeout.current = window.setTimeout(() => setNotice(''), 3500)
  }, [])
  const { room, selfId, iceServers } = session
  const creator = direct && !!session.recoveryKey
  const host = room.hostId === selfId
  const voice = useVoice(socket, room, selfId, connected, iceServers)
  const [install,setInstall]=useState(false)
  const share=useTabShare(room,selfId,connected,iceServers,notify)
  const me = room.members.find(m => m.id === selfId)
  const allowed = host || !!me?.canPause
  const prevHost = useRef(room.hostId)
  useEffect(() => {
    if (prevHost.current !== room.hostId && host) notify('Теперь вы ведущий')
    prevHost.current = room.hostId
  }, [room.hostId, host, notify])
  useEffect(() => {
    document.title = room.title + ' · Сеанс'
    return () => {
      clearTimeout(timeout.current)
      clearTimeout(copyTimer.current)
      document.title = 'Сеанс — совместный просмотр'
    }
  }, [])

  async function invite() {
    const url = inviteURL(room.id)
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      const input = document.createElement('textarea')
      input.value = url
      document.body.append(input)
      input.select()
      let done = false
      try { done = document.execCommand('copy') } catch { /* Show manual copy below. */ }
      input.remove()
      if (!done) { setLink(url); return }
    }
    setCopied(true)
    clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopied(false), 2400)
  }

  const props = { session, connected, notify }
  return <div className="watch">
    <header className="room-nav">
      <Brand />
      <span className="room-title" title={room.title}>{room.protected && <LockKeyhole/>}<span className="truncate">{room.title}</span></span>
      <span title={direct ? (creator ? "Ваше устройство поддерживает работу комнаты" : "Связь с создателем по WebRTC") : undefined} className={'connection' + (connected ? '' : ' reconnecting')} role="status">
        <i />{connected ? (creator ? 'Вы создатель' : 'В комнате') : 'Переподключаемся…'}
      </span>
      <button className="tinted" data-testid="invite" onClick={invite}>
        {copied ? <><Check />Скопировано</> : <><Link2 /><span>Скопировать ссылку</span></>}
      </button>
      <button className="exit" aria-label="Выйти из комнаты" onClick={() => setExiting(true)}><LogOut /><span>Выйти</span></button>
    </header>
    <main className="watch-layout">
      <div className="screen-column">
        {room.player.media?.kind==='screen'
          ? <Screen room={room} host={host} allowed={allowed} share={share} notify={notify} install={()=>setInstall(true)}/>
          : <Player canSeek={host || !!me?.canSeek} room={room} host={host} allowed={allowed} share={share} connected={connected} notify={notify} />}
        <Programme {...props}/>
        <VoicePanel voice={voice} connected={connected} />
      </div>
      <aside>
        <Participants {...props} voice={voice} />
        <Chat {...props} />
      </aside>
    </main>
    {install&&<Install close={()=>setInstall(false)}/>}
    {notice && <div className="notice" role="status">{notice}</div>}
    {exiting && <Dialog title="Выйти из комнаты?" close={() => setExiting(false)}>
      <p>{creator ? 'Когда вы выйдете, у друзей прервётся связь с комнатой. ' : host && room.members.length > 1 ? 'Управление перейдёт к следующему участнику. ' : ''}{room.persistent ? 'Комната сохранится в списке на этом устройстве.' : creator ? 'Временная комната закроется.' : 'Вы сможете вернуться по ссылке, пока комната открыта.'}</p>
      <div className="confirm-row">
        <button className="secondary" onClick={() => setExiting(false)}>Остаться</button>
        <button className="danger" onClick={() => {voice.leave(); leave()}}>Выйти</button>
      </div>
    </Dialog>}
    {link && <Dialog title="Ссылка на комнату" close={() => setLink('')}>
      <p>Браузер запретил доступ к буферу обмена. Скопируйте ссылку вручную.</p>
      <input className="field" readOnly defaultValue={link} onFocus={e => e.target.select()} />
    </Dialog>}
  </div>
}
