import { useEffect, useRef, useState } from 'react'
import { REACTIONS } from '../shared/protocol'
import { request, socket } from './connection'
import type { Notice } from './common'

type Float = { id: number; emoji: string; x: number }

export function ReactionLayer() {
  const [items, setItems] = useState<Float[]>([])
  const seq = useRef(0)
  useEffect(() => {
    const timers = new Set<number>()
    function show({ emoji }: { emoji: string }) {
      const id = ++seq.current
      const x = 10 + Math.random() * 80
      setItems(prev => [...prev.slice(-14), { id, x, emoji }])
      const timer = window.setTimeout(() => {
        timers.delete(timer)
        setItems(prev => prev.filter(item => item.id !== id))
      }, 2300)
      timers.add(timer)
    }
    socket.on('reaction', show)
    return () => { socket.off('reaction', show); timers.forEach(t => clearTimeout(t)) }
  }, [])
  return <div className="reaction-layer" aria-hidden="true">
    {items.map(item => <span key={item.id} style={{left:item.x+'%'}}>{item.emoji}</span>)}
  </div>
}

export function Reactions({notify, connected}: { notify: Notice; connected: boolean }) {
  const last = useRef(-1000)
  function send(emoji: string) {
    if (performance.now() - last.current < 430 || !socket.connected) return
    last.current = performance.now()
    void request(socket.timeout(4000).emitWithAck('reaction', {emoji})).catch(e => notify(e.message))
  }
  return <div className="reactions" role="group" aria-label="Реакции">
    {REACTIONS.map(emoji => <button key={emoji} title={'Отправить ' + emoji} disabled={!connected}
      onClick={() => send(emoji)}>{emoji}</button>)}
  </div>
}
