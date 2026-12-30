import { useEffect, useRef, useState } from 'react'
import { Check, CircleDashed, ListVideo, Plus, SkipForward, ThumbsUp, Trash2 } from 'lucide-react'
import type { Result, Session } from '../shared/protocol'
import { request, socket } from './connection'
import { Dialog, type Notice } from './common'
import { Reactions } from './Reactions'
import { videoLink } from './mediaSource'

type Props = {session: Session; connected: boolean; notify: Notice}
export function Programme({session: {room, selfId}, connected, notify}: Props) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const adding = useRef<AbortController | null>(null)
  useEffect(() => () => adding.current?.abort(), [])
  const host = selfId === room.hostId
  const { queue, members, player, waitForAll } = room
  const me = members.find(m => m.id === selfId)
  const ordered = [...queue].sort((a,b) => b.votes.length - a.votes.length)
  const film = player.media?.kind !== 'screen' && player.media
  const waiting = members.filter(m => !m.confirmed)
  function close() {
    adding.current?.abort()
    setError('')
    setOpen(false)
  }
  async function add() {
    if (busy || !socket.connected || !value.trim()) return
    setBusy(true)
    setError('')
    const controller = adding.current = new AbortController()
    try {
      const source = await videoLink(value.trim(), controller.signal)
      if (source.kind !== 'url' || controller.signal.aborted || !socket.connected) return
      await request(socket.timeout(6000).emitWithAck('queue:add', source))
      setValue('')
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally { setBusy(false) }
  }
  async function send(action: Promise<Result>, dismiss = false) {
    setError('')
    try {
      await request(action)
      if (dismiss) close()
    } catch (e) {
      if (open) setError((e as Error).message)
      else notify((e as Error).message)
    }
  }
  return <>
    <section className="programme">
      <button className="queue-button" data-testid="queue" onClick={()=>setOpen(true)}>
        <ListVideo/>Очередь <b>{queue.length}</b>
      </button>
      {film && waitForAll && !player.playing && <button className="confirm-ready" data-testid="confirm-ready"
        disabled={!connected || !me?.ready} aria-pressed={!!me?.confirmed}
        onClick={() => void send(socket.timeout(5000).emitWithAck('confirm', {mediaId:film.id, confirmed:!me?.confirmed}))}>
        {me?.confirmed ? <Check/> : <CircleDashed/>}Я готов · {members.length-waiting.length}/{members.length}
      </button>}
      <Reactions notify={notify} connected={connected}/>
    </section>
    {film && waitForAll && !player.playing && <div className="waiting-for" role="status">
      {waiting.length ? 'Ждём подтверждения от ' + waiting.map(m=>m.name).join(', ') : 'Все готовы. Можно запускать видео.'}
    </div>}
    {open && <Dialog title="Очередь просмотра" close={close}>
      <p>Следующим включится видео с наибольшим числом голосов. При равенстве первым пойдёт то, которое добавили раньше.</p>
      {host && <form className="queue-add" onSubmit={e=>{e.preventDefault();void add()}}>
        <input className="field" placeholder="Прямая ссылка на видео" aria-label="Добавить в очередь" type="url"
          maxLength={4096} value={value} onChange={e=>setValue(e.target.value)} disabled={busy} required />
        <button className="tinted" disabled={busy || !value.trim() || !connected} aria-label="Добавить в очередь"><Plus/></button>
      </form>}
      <div className="queue-list">
        {ordered.map((item,i)=><div key={item.id} className="queue-item">
          <span>{i+1}</span><strong className="truncate" title={item.name}>{item.name}</strong>
          <button aria-pressed={item.votes.includes(selfId)} title="Голосовать" disabled={!connected}
            onClick={() => void send(socket.timeout(5000).emitWithAck('queue:vote',{id:item.id}))}>
            <ThumbsUp/>{item.votes.length}
          </button>
          {host && <button title="Убрать из очереди" disabled={!connected}
            onClick={() => void send(socket.timeout(5000).emitWithAck('queue:remove',{id:item.id}))}><Trash2/></button>}
        </div>)}
        {!queue.length && <div className="soft">Очередь пока пуста</div>}
      </div>
      {host && <label className="grant">
        Ждать готовности всех перед запуском
        <input type="checkbox" checked={waitForAll} disabled={!connected}
          onChange={e => void send(socket.timeout(5000).emitWithAck('waitForAll',{enabled:e.target.checked}))}/>
      </label>}
      {host && queue.length > 0 && <button data-testid="queue-next" className="primary full" disabled={!connected || !!room.shares.length}
        onClick={()=>void send(socket.timeout(5000).emitWithAck('queue:next'),true)}>
        <SkipForward/>{player.media ? 'Перейти к следующему' : 'Начать просмотр'}
      </button>}
      {!!room.shares.length && <p>Сначала завершите демонстрации.</p>}
      {error && <div role="alert" className="error">{error}</div>}
    </Dialog>}
  </>
}
