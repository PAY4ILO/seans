import { randomUUID } from 'node:crypto'
import type { Action, Media, Player, Source } from '../shared/protocol.ts'

export function validDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 7 * 86400
}

export function parseSource(source: Source): Media | string {
  if (source?.kind === 'screen') {
    return { id: randomUUID(), kind: 'screen', name: 'Показ вкладки', duration: null, remote: false }
  }
  if (source?.kind === 'local') {
    if (typeof source.name !== 'string' || !source.name.trim() || source.name.length > 255 ||
        !validDuration(source.duration)) return 'Не удалось определить название или длительность файла.'
    return { id: randomUUID(), kind: 'local', name: source.name.trim(), duration: source.duration }
  }
  const hint = 'Нужна прямая ссылка HTTP или HTTPS на видео. Для страницы с плеером выберите «Показать вкладку».'
  if (source?.kind !== 'url' || typeof source.url !== 'string' || source.url.length > 4096) return hint
  try {
    const url = new URL(source.url.trim())
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return hint
    const name = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1)).slice(0, 255) || url.hostname
    url.hash = ''
    return { id: randomUUID(), kind: 'url', url: url.href, name, duration: null,
      hls: source.hls === true || /\.m3u8$/i.test(url.pathname) }
  } catch {
    return hint
  }
}

// The only running clock is this server's. A command never supplies elapsed time.
export function updatePlayer(player: Player, input: Action): string | undefined {
  const { media } = player
  if (!media || input?.mediaId !== media.id) return 'Видео уже изменилось.'
  if (media.kind === 'screen') return 'Управляйте показом в исходной вкладке.'
  const now = Date.now()
  const end = media.duration ?? 7 * 86400
  const elapsed = player.playing ? Math.max(now - player.updatedAt, 0) / 1000 : 0
  let position = Math.min(player.position + elapsed, end)
  if (input.action === 'seek') {
    if (!Number.isFinite(input.position) || input.position < 0) return 'Некорректная позиция.'
    position = Math.min(input.position, end)
  } else if (input.action === 'play') {
    if (position >= end) position = 0
    player.playing = true
  } else if (input.action === 'pause') {
    player.playing = false
  } else {
    return 'Неизвестная команда.'
  }
  player.position = position
  player.updatedAt = now
  if (position >= end) player.playing = false
}
