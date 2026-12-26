import type { Signal } from '../shared/protocol.ts'

export function readIceServers(raw: string | undefined): RTCIceServer[] {
  if (!raw) return []
  try {
    const config: unknown = JSON.parse(raw)
    if (Array.isArray(config) && config.every(entry => {
      const urls = Array.isArray(entry?.urls) ? entry.urls : [entry?.urls]
      return urls.length > 0 && urls.every((url: unknown) =>
        typeof url === 'string' && /^(stun|turn|turns):\S+$/i.test(url)) &&
        (entry.username === undefined || typeof entry.username === 'string') &&
        (entry.credential === undefined || typeof entry.credential === 'string')
    })) return config
  } catch {
    // Never log the supplied JSON, which may contain TURN credentials.
  }
  console.warn('Ошибка в ICE_SERVERS. Голосовой чат запущен без STUN/TURN.')
  return []
}

export function readSignal(signal: Signal): Signal | null {
  if (!signal || typeof signal !== 'object') return null
  if ('description' in signal) {
    const description = signal.description
    if ((description?.type !== 'offer' && description?.type !== 'answer') ||
        typeof description.sdp !== 'string' || !description.sdp || description.sdp.length > 65536) return null
    return { description: { type: description.type, sdp: description.sdp } }
  }
  if (!signal.candidate) return null
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = signal.candidate
  if (typeof candidate !== 'string' || candidate.length > 2048 ||
      (sdpMid != null && typeof sdpMid !== 'string') ||
      (sdpMLineIndex != null && !Number.isInteger(sdpMLineIndex)) ||
      (usernameFragment != null && typeof usernameFragment !== 'string')) return null
  return { candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } }
}
