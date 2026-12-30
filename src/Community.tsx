import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowRightLeft, Check, Crown, Headphones, ImagePlus, MessageCircle, Mic, MicOff, PhoneOff, SendHorizontal,
  Smile, UsersRound, Volume2, VolumeX, X } from 'lucide-react'
import type { Member, Permissions, Session } from '../shared/protocol'
import { Dialog, type Notice } from './common'
import { request, socket } from './connection'
import { chatImage, imageTypes } from './chatImage'
import type { Voice } from './useVoice'
import './community.css'

interface Props { session: Session; connected: boolean; notify: Notice }

function Avatar({ name, id, avatar, speaking }: Pick<Member, 'name' | 'id' | 'avatar'> & {speaking?: boolean}) {
  const index = parseInt(id[0], 16) % 6
  return <span className={'avatar color' + index + (avatar ? ' face' : '') + (speaking ? ' speaking' : '')}
    aria-hidden="true">{avatar || Array.from(name)[0]?.toUpperCase()}</span>
}

const permissions = [
  ['canPause', 'Пауза и запуск', 'can-pause'],
  ['canSeek', 'Перемотка', 'can-seek'],
  ['canShare', 'Показ экрана', 'can-share'],
  ['canManage', 'Управление участниками', 'can-manage'],
] as const
function Rights({ session: { room, selfId }, connected, close }: Omit<Props, 'notify'> & {close: () => void}) {
  const [problem, setProblem] = useState('')
  const [kick, setKick] = useState('')
  const [busy, setBusy] = useState(false)
  const host = selfId === room.hostId
  const members = room.members.filter(m => m.id !== room.hostId && m.id !== selfId && (host || !m.canManage))
  async function change(memberId: string, rights?: Partial<Permissions>) {
    setProblem('')
    setBusy(true)
    try {
      if (rights) await request(socket.timeout(5000).emitWithAck('permission', { memberId, ...rights }))
      else await request(socket.timeout(5000).emitWithAck('kick', { memberId }))
      setKick('')
    } catch (e) { setProblem((e as Error).message) }
    finally { setBusy(false) }
  }
  return <Dialog title="Права участников" close={close}>
    <p>{members.length ? 'Изменения действуют сразу. При смене ведущего права сбрасываются.' : 'Нет участников, которым можно выдать права.'}</p>
    {members.map(m => <div key={m.id} className="member-rights">
      <div className="rights-person">
        <Avatar {...m} /><bdi className="truncate">{m.name}</bdi>
        <button onClick={() => setKick(kick === m.id ? '' : m.id)} disabled={busy || !connected}
          data-testid="kick">{kick === m.id ? 'Отмена' : 'Исключить'}</button>
      </div>
      {kick === m.id ? <button className="danger full" disabled={busy || !connected}
        onClick={() => change(m.id)} data-testid="confirm-kick">Исключить из комнаты?</button> :
        permissions.map(([key, title, testId]) => (host || key !== 'canManage') &&
          <label className="grant" key={key}>{title}
            <input type="checkbox" disabled={busy || !connected} data-testid={testId} checked={!!m[key]}
              onChange={e => change(m.id, { [key]: e.target.checked })} />
          </label>)}
    </div>)}
    {problem && <p className="error" role="alert">{problem}</p>}
    <button className="primary full" onClick={close}>Готово</button>
  </Dialog>
}

function Volume({ voice, member, close }: {voice: Voice; member: Member; close: () => void}) {
  const peer = voice.peers[member.id]
  const max = voice.boost ? 200 : 100
  return <Dialog title="Громкость участника" close={close}>
    <div className="rights-person"><Avatar {...member} /><bdi className="truncate">{member.name}</bdi>
      <strong>{peer.muted ? 0 : peer.volume}%</strong>
    </div>
    <input type="range" min="0" max={max} step="5" value={peer.muted ? 0 : peer.volume}
      style={{ '--progress': (peer.muted ? 0 : peer.volume * 100 / max) + '%' } as CSSProperties}
      aria-label={'Громкость · ' + member.name} data-testid="peer-level"
      onChange={e => voice.setLevel(member.id, { muted: false, volume: e.target.valueAsNumber })} />
    <p>Только для вас. Остальные слышат собеседника как обычно.</p>
    <button className="secondary full" data-testid="peer-mute" aria-pressed={peer.muted || !peer.volume}
      onClick={() => voice.setLevel(member.id, peer.volume ? { muted: !peer.muted } : { muted: false, volume: 100 })}>
      {peer.muted || !peer.volume ? <><Volume2 />Включить звук</> : <><VolumeX />Отключить звук</>}
    </button>
  </Dialog>
}

export function Participants({ session, connected, notify, voice }: Props & {voice: Voice}) {
  const { room, selfId } = session
  const [selected, setSelected] = useState<Member | null>(null)
  const [rights, setRights] = useState(false)
  const [level, setLevel] = useState('')
  const host = selfId === room.hostId
  const canManage = host || room.members.find(m => m.id === selfId)?.canManage
  const adjusting = room.members.find(m => m.id === level && voice.peers[m.id])
  async function transfer(memberId: string) {
    try {
      await request(socket.timeout(5000).emitWithAck('transfer', { memberId }))
      notify('Управление передано')
    } catch (e) { notify((e as Error).message) }
    setSelected(null)
  }
  useEffect(() => { if (!adjusting) setLevel('') }, [adjusting])
  return <section className="members" data-testid="members">
    <h2 className="section-title"><UsersRound />Участники <span className="count">{room.members.length}</span>
      {canManage && <button className="rights" data-testid="permissions" onClick={() => setRights(true)}>Права</button>}</h2>
    {rights && canManage && <Rights session={session} connected={connected} close={() => setRights(false)} />}
    {adjusting && <Volume voice={voice} member={adjusting} close={() => setLevel('')} />}
    <div className="member-list">
      {room.members.map(m => {
        const peer = voice.peers[m.id]
        const speaking = !m.muted && (selfId === m.id ? voice.speaking : peer?.speaking)
        const ready = room.waitForAll && room.player.media?.kind !== 'screen' ? m.confirmed : m.ready
        const quiet = peer && (peer.muted || !peer.volume)
        return <div className="member" key={m.id}>
          <Avatar {...m} speaking={speaking} />
          <div className="person">
            <div className="member-name">
              <bdi className="truncate">{m.name}</bdi>{selfId === m.id && <small>вы</small>}
              {m.id === room.hostId && <Crown className="crown" aria-label="Ведущий" />}
            </div>
            <div className="ready">
              {speaking ? <span className="positive">Говорит</span> :
                room.player.media ? ready ? <span className="positive"><Check />Готов</span> : 'Не готов'
                : m.id === room.hostId ? 'Ведущий' : m.canManage ? 'Модератор' : 'В комнате'}
            </div>
            {peer && <div className="peer-route" title={peer.route === 'Через узел комнаты' ? 'Пинг до узла комнаты' : 'Пинг до собеседника'}>
              {peer.route}{peer.ping !== undefined && ' · ' + peer.ping + ' мс'}
            </div>}
          </div>
          {m.voiceId && (m.muted ? <MicOff aria-label="Микрофон выключен" /> : <Mic className="positive" aria-label="Микрофон включён" />)}
          {peer && <button className={'icon' + (quiet ? ' quiet' : '')} title={'Громкость · ' + m.name}
            data-testid="peer-volume" onClick={() => setLevel(m.id)}>
            {quiet ? <VolumeX /> : <Volume2 />}
          </button>}
          {host && m.id !== selfId && <button className="icon" title={'Передать управление · ' + m.name}
            data-testid="transfer" disabled={!connected} onClick={() => setSelected(m)}><ArrowRightLeft /></button>}
        </div>
      })}
      {!room.members.some(m => m.id === room.hostId) && <p className="soft">Ведущий переподключается…</p>}
    </div>
    {selected && host && <Dialog title="Передать управление?" close={() => setSelected(null)}>
      <p>Теперь <bdi>{selected.name}</bdi> сможет выбирать видео и управлять просмотром для всех. Вы останетесь зрителем. {session.recoveryKey && 'Чтобы комната продолжала работать, оставьте её открытой на своём устройстве.'}</p>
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
  const [attachment, setAttachment] = useState('')
  const [preview, setPreview] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const bottom = useRef(true)
  function scrollToBottom() {
    if (log.current && bottom.current) log.current.scrollTop = log.current.scrollHeight
  }
  useEffect(() => {
    if (messages.at(-1)?.senderId === session.selfId) bottom.current = true
    scrollToBottom()
  }, [messages, session.selfId, attachment])
  async function attach(file?: File) {
    if (!file || busy) return
    setEmoji(false)
    setBusy(true)
    try { setAttachment(await chatImage(file)) }
    catch (e) { notify((e as Error).message) }
    finally { setBusy(false) }
  }
  async function send() {
    if (!(draft.trim() || attachment) || !connected || busy) return
    const text = draft
    setEmoji(false)
    setBusy(true)
    field.current?.focus()
    try {
      await request(socket.timeout(attachment ? 15000 : 5000).emitWithAck('chat', { text, image: attachment || undefined }))
      setDraft(d => d === text ? '' : d)
      setAttachment('')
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
          <Avatar name={m.name} id={m.senderId} avatar={m.avatar} />
          <div>
            <div className="message-top"><bdi className="truncate">{m.name}</bdi>
              <time>{new Date(m.at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</time>
            </div>
            {m.text && <p dir="auto">{m.text}</p>}
            {m.image && /^data:image\/(jpeg|png|gif|webp);base64,/.test(m.image) &&
              <button className="chat-image" onClick={() => setPreview(m.image!)}>
                <img src={m.image} alt={'Изображение от ' + m.name} decoding="async" onLoad={scrollToBottom} />
              </button>}
          </div>
        </article>)}
    </div>
    {preview && <Dialog title="Изображение" close={() => setPreview('')}><img className="chat-preview" src={preview} alt="Вложение из чата" /></Dialog>}
    {attachment && <div className="attachment">
      <img src={attachment} alt="Вложение" />
      <button type="button" className="icon" title="Убрать вложение" disabled={busy} onClick={() => setAttachment('')}><X /></button>
    </div>}
    <form className="compose" onSubmit={e => {e.preventDefault(); void send()}} onKeyDown={e => { if (e.key === 'Escape') setEmoji(false) }}>
      {emoji && <div className="reactions">{faces.map(face => <button type="button" key={face} onClick={() => {
        setDraft(d => d.length + face.length <= 1000 ? d + face : d)
        setEmoji(false)
        field.current?.focus()
      }}>{face}</button>)}</div>}
      <input placeholder="Сообщение…" data-testid="chat-input" aria-label="Сообщение" ref={field} maxLength={1000} value={draft}
        onChange={e => setDraft(e.target.value)} onFocus={() => setEmoji(false)}
        onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); void attach(e.clipboardData.files[0]) } }} />
      <input hidden type="file" ref={picker} accept={imageTypes} data-testid="chat-file"
        onChange={e => { void attach(e.target.files?.[0]); e.target.value = '' }} />
      <button type="button" className="icon" title="Фото или GIF до 512 КБ" disabled={busy} onClick={() => picker.current?.click()}><ImagePlus /></button>
      <button type="button" className="icon" title="Эмодзи" aria-expanded={emoji} onClick={() => setEmoji(!emoji)}><Smile /></button>
      <button className="send icon" title="Отправить" disabled={!connected || busy || !(draft.trim() || attachment)}><SendHorizontal /></button>
    </form>
  </section>
}

export function VoicePanel({ voice, connected }: {voice: Voice; connected: boolean}) {
  const micLabel = voice.ptt ? (voice.muted ? 'Удерживайте V' : 'Говорите') :
    voice.muted ? 'Включить микрофон' : 'Выключить микрофон'
  return <section className="voice">
    <div className="voice-row">
      <span className={'headset' + (voice.joined ? ' online' : '')}><Headphones /></span>
      <div className="voice-label"><h2>Голосовой чат</h2>
        <span data-testid="voice-status" className={voice.joined ? 'positive' : ''}>{voice.status}</span></div>
      {voice.joined || voice.pending ? <>
        {voice.joined && <button data-testid="voice-toggle" aria-pressed={!voice.muted}
          className={(voice.muted ? 'secondary' : 'tinted') + (voice.ptt ? ' push-to-talk' : '')}
          onClick={voice.toggleMic}
          onPointerDown={e => {
            if (voice.ptt && e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); voice.hold(true) }
          }}
          onPointerUp={() => voice.hold(false)} onLostPointerCapture={() => voice.hold(false)}
          onPointerCancel={() => voice.hold(false)} onContextMenu={e => { if (voice.ptt) e.preventDefault() }}
          onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') voice.hold(true) }}
          onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') voice.hold(false) }}
          onBlur={() => voice.hold(false)}
          aria-label={micLabel} title={voice.ptt ? 'Удерживайте кнопку или клавишу V' : micLabel + ' · Ctrl+Shift+M'}>
          {voice.muted ? <MicOff /> : <Mic />}<span>{micLabel}</span>
        </button>}
        <button data-testid="voice-leave" className="hangup icon" title="Выйти из голоса" onClick={voice.leave}><PhoneOff /></button>
      </> : <button data-testid="voice-join" className="secondary" onClick={voice.join} disabled={!connected}><Mic />Войти в голос</button>}
    </div>
    {voice.joined && <div className="voice-options">
      <button disabled={!voice.noiseSupported || voice.noisePending} data-testid="voice-noise"
        aria-pressed={voice.noiseSupported && voice.noise} onClick={() => voice.setNoise(!voice.noise)}>
        {voice.noiseSupported ? 'Шумоподавление' : 'Шумоподавление недоступно'}
      </button>
      <button aria-pressed={voice.ptt} data-testid="voice-ptt" onClick={() => voice.setPtt(!voice.ptt)}>Push-to-Talk</button>
      <span>{voice.ptt ? 'Удерживайте кнопку микрофона или V' : 'Микрофон · Ctrl+Shift+M'}</span>
    </div>}
    {voice.joined && (voice.viaServer || voice.canRelay) && <div className="voice-route">
      {voice.viaServer && <span data-testid="voice-via-server">Голос через узел комнаты</span>}
      {voice.canRelay && <button className="positive" data-testid="voice-relay" onClick={voice.useRelay}>Подключить через узел комнаты</button>}
    </div>}
    {voice.noiseError && <div role="alert" className="error">{voice.noiseError}</div>}
    {voice.error && <div className="error" role="alert">{voice.error}</div>}
    {voice.needsGesture && <button onClick={voice.resumeAudio} className="tinted full">Включить звук голосового чата</button>}
  </section>
}
