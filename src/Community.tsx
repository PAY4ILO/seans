import { useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, Check, Crown, Headphones, MessageCircle, Mic, MicOff, PhoneOff, SendHorizontal, Smile, UsersRound } from 'lucide-react'
import type { Member, Session } from '../shared/protocol'
import { Dialog, type Notice } from './common'
import { request, socket } from './connection'
import type { Voice } from './useVoice'

interface Props { session: Session; connected: boolean; notify: Notice }

function Avatar({ name, id }: {name: string; id: string}) {
  const index = parseInt(id[0], 16) % 6
  return <span className={'avatar color' + index} aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>
}

export function Participants({ session: { room, selfId }, connected, notify }: Props) {
  const [selected, setSelected] = useState<Member | null>(null)
  const [rights,setRights]=useState(false)
  const [problem,setProblem]=useState('')
  async function grant(memberId:string,canPause:boolean){
    setProblem('')
    try {await request(socket.timeout(5000).emitWithAck('permission',{memberId,canPause}))}
    catch(e){setProblem((e as Error).message)}
  }
  async function transfer(memberId: string) {
    try {
      await request(socket.timeout(5000).emitWithAck('transfer', { memberId }))
      notify('Управление передано')
    } catch (e) { notify((e as Error).message) }
    setSelected(null)
  }
  return <section className="members" data-testid="members">
    <h2 className="section-title"><UsersRound />Участники <span className="count">{room.members.length}</span>
      {selfId===room.hostId&&<button className="rights" data-testid="permissions" onClick={()=>setRights(true)}>Права</button>}</h2>
    {rights&&selfId===room.hostId&&<Dialog title="Кому разрешена пауза?" close={()=>setRights(false)}>
      <p>Выбранные друзья смогут ставить видео на паузу и продолжать просмотр для всех. Перемотка и выбор видео останутся у вас.</p>
      {room.members.length===1&&<p>Пригласите друзей, чтобы выдать права.</p>}
      {room.members.filter(m=>m.id!==selfId).map(m=><label key={m.id} className="grant">
        <Avatar {...m}/><span className="truncate">{m.name}</span>
        <input type="checkbox" disabled={!connected} data-testid="can-pause" checked={m.canPause} onChange={e=>grant(m.id,e.target.checked)}/>
      </label>)}
      {problem&&<div className="error">{problem}</div>}
      <p>При смене ведущего права сбрасываются. Для управления вкладкой ведущему нужно подключить плеер через расширение.</p>
      <button className="primary full" onClick={()=>setRights(false)}>Готово</button>
    </Dialog>}
    <div className="member-list">
      {room.members.map(m => <div className="member" key={m.id}>
        <Avatar {...m} />
        <div className="person">
          <div className="member-name">
            <bdi className="truncate">{m.name}</bdi>{selfId === m.id && <small>вы</small>}
            {m.id === room.hostId && <Crown className="crown" aria-label="Ведущий" />}
            {m.canPause&&<small className="positive">Пауза</small>}
          </div>
          <div className="ready">
            {room.player.media ? m.ready ? <span className="positive"><Check />Готов</span> : 'Не готов'
              : m.id === room.hostId ? 'Ведущий' : 'В комнате'}
          </div>
        </div>
        {m.voiceId && (m.muted ? <MicOff aria-label="Микрофон выключен" /> : <Mic className="positive" aria-label="Микрофон включён" />)}
        {selfId === room.hostId && m.id !== selfId && <button className="icon" title={'Передать управление · ' + m.name}
          data-testid="transfer" disabled={!connected} onClick={() => setSelected(m)}><ArrowRightLeft /></button>}
      </div>)}
      {!room.members.some(m => m.id === room.hostId) && <p className="soft">Ведущий переподключается…</p>}
    </div>
    {selected && <Dialog title="Передать управление?" close={() => setSelected(null)}>
      <p>Теперь <bdi>{selected.name}</bdi> сможет выбирать видео, запускать, останавливать и перематывать его для всех. Вы останетесь зрителем.</p>
      <button data-testid="confirm-transfer" className="primary full" disabled={!connected} onClick={() => transfer(selected.id)}>Передать управление</button>
    </Dialog>}
  </section>
}

const faces = ['😂','❤️','🔥','👏','😮','😍','🥹','🤔','🍿','👍','😱','😎']
export function Chat({ session, connected, notify }: Props) {
  const { messages } = session
  const [draft, setDraft] = useState('')
  const [emoji, setEmoji] = useState(false)
  const [busy, setBusy] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const bottom = useRef(true)
  useEffect(() => {
    const el = log.current
    if (el && (bottom.current || messages.at(-1)?.senderId === session.selfId)) el.scrollTop = el.scrollHeight
  }, [messages, session.selfId])
  async function send() {
    if (!draft.trim() || !connected || busy) return
    const text = draft
    setEmoji(false)
    setBusy(true)
    field.current?.focus()
    try {
      await request(socket.timeout(5000).emitWithAck('chat', { text }))
      setDraft(d => d === text ? '' : d)
    } catch (e) { notify((e as Error).message) }
    setBusy(false)
  }

  return <section className="chat">
    <h2 className="section-title"><MessageCircle />Чат</h2>
    <div ref={log} className="messages" role="log" onScroll={e => {
      const el = e.currentTarget
      bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 50
    }}>
      {messages.length === 0 ? <div className="empty-chat"><MessageCircle /><span>Сообщений пока нет</span></div> :
        messages.map(m => <article key={m.id}>
          <Avatar name={m.name} id={m.senderId} />
          <div>
            <div className="message-top"><bdi className="truncate">{m.name}</bdi>
              <time>{new Date(m.at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</time>
            </div>
            <p dir="auto">{m.text}</p>
          </div>
        </article>)}
    </div>
    <form className="compose" onSubmit={e => {e.preventDefault(); void send()}} onKeyDown={e => { if (e.key === 'Escape') setEmoji(false) }}>
      {emoji && <div className="reactions">{faces.map(face => <button type="button" key={face} onClick={() => {
        setDraft(d => d.length + face.length <= 1000 ? d + face : d)
        setEmoji(false)
        field.current?.focus()
      }}>{face}</button>)}</div>}
      <input placeholder="Сообщение…" data-testid="chat-input" aria-label="Сообщение" ref={field} maxLength={1000} value={draft}
        onChange={e => setDraft(e.target.value)} onFocus={() => setEmoji(false)} />
      <button type="button" className="icon" title="Эмодзи" aria-expanded={emoji} onClick={() => setEmoji(!emoji)}><Smile /></button>
      <button className="send icon" title="Отправить" disabled={!connected || busy || !draft.trim()}><SendHorizontal /></button>
    </form>
  </section>
}

export function VoicePanel({ voice, connected }: {voice: Voice; connected: boolean}) {
  return <section className="voice">
    <div className="voice-row">
      <span className={'headset' + (voice.joined ? ' online' : '')}><Headphones /></span>
      <div className="voice-label"><h2>Голосовой чат</h2>
        <span data-testid="voice-status" className={voice.joined ? 'positive' : ''}>{voice.status}</span></div>
      {voice.joined || voice.pending ? <>
        {voice.joined && <button data-testid="voice-toggle" aria-pressed={!voice.muted}
          className={voice.muted ? 'secondary' : 'tinted'} onClick={voice.toggleMic}
          title={voice.muted ? 'Включить микрофон' : 'Выключить микрофон'}>
          {voice.muted ? <MicOff /> : <Mic />}<span>{voice.muted ? 'Включить микрофон' : 'Выключить микрофон'}</span>
        </button>}
        <button data-testid="voice-leave" className="hangup icon" title="Выйти из голоса" onClick={voice.leave}><PhoneOff /></button>
      </> : <button data-testid="voice-join" className="secondary" onClick={voice.join} disabled={!connected}><Mic />Войти в голос</button>}
    </div>
    {voice.joined && (voice.viaServer || voice.canRelay) && <div className="voice-route">
      {voice.viaServer && <span data-testid="voice-via-server">Голос через сервер</span>}
      {voice.canRelay && <button className="positive" data-testid="voice-relay" onClick={voice.useRelay}>Подключить через сервер</button>}
    </div>}
    {voice.error && <div className="error" role="alert">{voice.error}</div>}
    {voice.needsGesture && <button onClick={voice.resumeAudio} className="tinted full">Включить звук голосового чата</button>}
  </section>
}
