import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Brand() {
  return <span className="brand"><img src={import.meta.env.BASE_URL + 'play.svg'} alt="" />Сеанс</span>
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={dialog} aria-labelledby="dialog-title" onCancel={close}
    onClick={e => { if (e.target === dialog.current) close() }}>
    <div className="dialog-body">
      <div className="dialog-heading">
        <h2 id="dialog-title">{title}</h2>
        <button className="icon" aria-label="Закрыть" onClick={close}><X /></button>
      </div>
      {children}
    </div>
  </dialog>
}

export type Notice = (message: string) => void

export function timeLabel(n: number) {
  if (!Number.isFinite(n) || n < 0) n = 0
  const hours = Math.floor(n / 3600)
  const pad = (a: number) => String(Math.floor(a)).padStart(2, '0')
  return (hours ? hours + ':' : '') + pad(n / 60 % 60) + ':' + pad(n % 60)
}
