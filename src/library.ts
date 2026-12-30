import { AVATARS, type Session } from '../shared/protocol'

export type Bookmark = {
  id: string; title: string; protected: boolean
  owner: boolean
}

export function readProfile() {
  const fallback = { name:'', avatar: AVATARS[0] }
  try {
    const profile = JSON.parse(localStorage.getItem('seans.profile') || 'null')
    if (typeof profile?.name === 'string' && AVATARS.includes(profile?.avatar)) return profile as typeof fallback
  } catch { /* Storage may be disabled. */ }
  return fallback
}
export function saveProfile(name: string, avatar: string) {
  try { localStorage.setItem('seans.profile', JSON.stringify({name, avatar})) } catch { /* Optional */ }
}

export function library(): Bookmark[] {
  try {
    const items = JSON.parse(localStorage.getItem('seans.library') || '[]')
    if (Array.isArray(items)) return items.filter(v => /^[\w-]{22}$/.test(v.id) && typeof v.title === 'string')
  } catch { /* Ignore invalid bookmarks. */ }
  return []
}
export function forget(id: string) {
  try { localStorage.setItem('seans.library', JSON.stringify(library().filter(b=>b.id!==id))) } catch { /* Optional */ }
}

export function ownerKey(id: string | undefined) {
  if (!id) return undefined
  try {
    const key = 'seans.owner.' + id
    return localStorage.getItem(key) || sessionStorage.getItem(key) || undefined
  } catch { return undefined }
}

export function bookmark({room, recoveryKey}: Session) {
  try {
    if (recoveryKey) {
      const target = room.persistent ? localStorage : sessionStorage
      target.setItem('seans.owner.' + room.id, recoveryKey)
    }
    if (!room.persistent) return
    const entry: Bookmark = {id:room.id, title:room.title, protected:room.protected, owner:!!ownerKey(room.id)}
    localStorage.setItem('seans.library', JSON.stringify([entry,...library().filter(b=>b.id!==room.id)]))
  } catch { /* Full storage must not interrupt a live session. */ }
}
