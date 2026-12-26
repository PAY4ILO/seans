// Match patterns omit ports. Limit local access to the actual app ports and
// accept exactly the HTTPS origin packaged with a deployed copy.
const allowedOrigins = []
for (const pattern of chrome.runtime.getManifest().content_scripts[0].matches) {
  if (pattern === 'http://127.0.0.1/*' || pattern === 'http://localhost/*') {
    for (const port of [3000, 3018, 5173, 3091]) {
      allowedOrigins.push(new URL(pattern).origin + ':' + port)
    }
  } else if (/^https:\/\/[^*/]+\/\*$/.test(pattern)) {
    allowedOrigins.push(new URL(pattern).origin)
  }
}

function isRoom(url) {
  return allowedOrigins.includes(url.origin) && /^\/room\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
}

function isCommand(data) {
  return data?.type === 'seans:command' && typeof data.id === 'string' &&
    data.id.length > 0 && data.id.length <= 128 &&
    typeof data.handle === 'string' &&
    /^seans-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.handle) &&
    ['play', 'pause', 'state'].includes(data.action)
}
