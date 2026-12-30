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
