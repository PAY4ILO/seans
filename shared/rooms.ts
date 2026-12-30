import type { Media, Player, QueueItem, Restore } from './protocol.ts'
import { parseSource, validDuration } from './media.ts'

export type Library = {
  id: string
  title: string
  persistent: boolean
  passwordHash?: string
  queue: QueueItem[]
  player: Player
  waitForAll: boolean
  bookmarks: Map<string, number>
}

export function addToQueue(room: Library, input: {url: string; hls?: boolean}) {
  if (room.queue.length >= 30) return 'В очереди уже 30 видео.'
  const media = parseSource({kind:'url', url:input?.url, hls:input?.hls})
  if (typeof media === 'string') return media
  if (media.kind !== 'url') return 'Укажите ссылку на видео.'
  const {id, url, name, hls} = media
  room.queue.push({id, url, name, hls, votes: []})
}

// Browser backups are untrusted. Rebuild the sources instead of accepting
// client-provided identifiers, votes, timestamps or stream ownership.
export function restoreLibrary(room: Library, backup: Restore) {
  const invalid = 'Повреждена резервная копия комнаты.'
  if (!Array.isArray(backup.queue) || !backup.player || typeof backup.waitForAll !== 'boolean') return invalid
  room.waitForAll = backup.waitForAll
  for (const item of backup.queue) {
    const error = addToQueue(room, item)
    if (error) return error
  }
  const {media, position} = backup.player
  if (media === null || media?.kind === 'screen') return
  if (!media || !Number.isFinite(position) || position < 0 || position > 7 * 86400) return invalid
  const restored = media.kind === 'local'
    ? parseSource({kind: 'local', name: media.name, duration: media.duration ?? 0})
    : parseSource(media)
  if (typeof restored === 'string') return restored
  if (restored.kind === 'url' && validDuration(media.duration)) restored.duration = media.duration
  room.player.media = restored
  room.player.position = Math.min(position, restored.duration ?? Infinity)
}

function bookmarkKey(media: Media) {
  if (media.kind === 'url') return media.url
  if (media.kind === 'local') return 'local:' + media.duration + ':' + media.name
}

function position(player: Player) {
  const elapsed = player.playing ? Math.max(0, Date.now() - player.updatedAt) / 1000 : 0
  return Math.min(player.media?.duration ?? 7 * 86400, player.position + elapsed)
}

export function remember(room: Library) {
  const { player, bookmarks } = room
  const key = player.media && bookmarkKey(player.media)
  if (!key) return
  const value = position(player)
  bookmarks.delete(key)
  if (value && value !== player.media?.duration) bookmarks.set(key, value)
  if (bookmarks.size > 20) bookmarks.delete(bookmarks.keys().next().value!)
}

export function savedPosition(room: Library, media: Media) {
  return room.bookmarks.get(bookmarkKey(media) ?? '') ?? 0
}

// Store only the library. Chat, reconnect tokens, live streams and permissions
// belong to the running room and are never written to disk.
export function serialize(room: Library) {
  const {id, title, passwordHash, waitForAll, queue, bookmarks, player} = room
  const media = player.media?.kind === 'screen' ? null : player.media
  return JSON.stringify({
    id, title, passwordHash, waitForAll, persistent: room.persistent,
    queue: queue.map(item => ({ ...item, votes: [] })),
    bookmarks: [...bookmarks],
    player: { media, playing: false, position: media ? position(player) : 0, updatedAt: Date.now() },
  })
}

export interface LibraryStore {
  save(room: Library): void
  load(id: string): Library | undefined
  close?(): void
}

export function deserialize(raw: string): Library {
  const data = JSON.parse(raw)
  return { ...data, bookmarks: new Map(data.bookmarks) }
}

export const browserStore: LibraryStore = {
  save(room) {
    const target = room.persistent ? localStorage : sessionStorage
    target.setItem('seans:library:' + room.id, serialize(room))
  },
  load(id) {
    const key = 'seans:library:' + id
    const data = sessionStorage.getItem(key) || localStorage.getItem(key)
    if (data) {
      const result = deserialize(data)
      if (result.id === id) return result
    }
  },
}
