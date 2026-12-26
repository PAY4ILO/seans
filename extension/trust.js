// Match patterns omit ports. Limit local access to the actual app ports and
// accept exactly the HTTPS origin packaged with a deployed copy.
const allowedOrigins = []
const appPaths = new Map()
for (const pattern of chrome.runtime.getManifest().content_scripts[0].matches) {
  if (pattern === 'http://127.0.0.1/*' || pattern === 'http://localhost/*') {
    for (const port of [3000, 3018, 5173, 3091]) {
      allowedOrigins.push(new URL(pattern).origin + ':' + port)
    }
  } else if (/^https:\/\/[^*/]+\/(?:[\w-]+\/)*\*$/.test(pattern)) {
    const {origin, pathname} = new URL(pattern)
    allowedOrigins.push(origin)
    appPaths.set(origin, pathname.slice(0,-1))
  }
}

function isRoom(url) {
  const base = appPaths.get(url.origin) || '/'
  if (!allowedOrigins.includes(url.origin) || !url.pathname.startsWith(base)) return false
  if (url.pathname === base) return /^[\w-]{22}$/.test(new URLSearchParams(url.search).get('room') || '')
  return /^room\/[\w-]{22}\/?$/.test(url.pathname.slice(base.length))
}

function isCommand(data) {
  return data?.type === 'seans:command' && typeof data.id === 'string' &&
    data.id.length > 0 && data.id.length <= 128 &&
    typeof data.handle === 'string' &&
    /^seans-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.handle) &&
    ['play', 'pause', 'state'].includes(data.action)
}
