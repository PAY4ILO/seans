// These functions are serialized into the isolated world of one top-level
// document. Only the extension can see the stored reference to the player.
function bindPlayer(handle, permittedOrigins) {
  if (window !== window.top || !navigator.mediaDevices?.setCaptureHandleConfig) {
    return { error: 'Нужна страница с видео по HTTPS и браузер с поддержкой управления вкладкой.' }
  }
  if (permittedOrigins.includes(location.origin) && location.pathname.startsWith('/room/')) {
    return { error: 'Откройте расширение во вкладке с фильмом.' }
  }

  function area(element) {
    if (!element.isConnected) return 0
    const view = element.ownerDocument.defaultView
    if (!view) return 0
    const style = view.getComputedStyle(element)
    if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0) return 0
    if (element.checkVisibility && !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return 0
    const rect = element.getBoundingClientRect()
    const width = Math.min(view.innerWidth, rect.right) - Math.max(0, rect.left)
    const height = Math.min(view.innerHeight, rect.bottom) - Math.max(0, rect.top)
    return Math.max(0, width) * Math.max(0, height)
  }

  let best = null
  let largest = 0
  function findVideo(doc, frames = [], available = Infinity) {
    for (const video of doc.querySelectorAll('video')) {
      const visible = Math.min(available, area(video))
      if (visible > largest && (video.currentSrc || video.srcObject) && !video.error) {
        largest = visible
        best = { video, frames }
      }
    }
    for (const frame of doc.querySelectorAll('iframe')) {
      const child = frame.contentDocument // null for cross-origin frames
      const visible = Math.min(available, area(frame))
      if (child && visible > largest) findVideo(child, [...frames, frame], visible)
    }
  }
  findVideo(document)
  if (!best) return { error: 'Запустите видео и прокрутите страницу до плеера. Встроенный плеер с другого сайта недоступен.' }

  const { video, frames } = best
  const originalDocument = video.ownerDocument
  const originalSource = video.currentSrc
  const originalStream = video.srcObject
  const valid = () => video.ownerDocument === originalDocument &&
    video.currentSrc === originalSource && video.srcObject === originalStream &&
    !video.error && area(video) > 0 && frames.every(frame => area(frame) > 0)
  const binding = {
    handle,
    lifetime: new AbortController(),
    async command(action) {
      if (!valid()) return { ok: false, playing: false, error: 'Верните видео в область просмотра или подключите его заново.' }
      try {
        if (action === 'pause') video.pause()
        else if (action === 'play') await video.play()
        else if (action !== 'state') return { ok: false, playing: false }
      } catch {
        return { ok: false, playing: false, error: 'Запустите видео вручную на исходной странице.' }
      }
      return { ok: true, playing: !video.paused && !video.ended }
    },
  }
  navigator.mediaDevices.setCaptureHandleConfig({ handle, permittedOrigins, exposeOrigin: false })
  globalThis.__seansBinding?.lifetime.abort()
  globalThis.__seansBinding = binding
  window.addEventListener('pagehide', () => {
    if (globalThis.__seansBinding === binding) {
      delete globalThis.__seansBinding
      navigator.mediaDevices.setCaptureHandleConfig({})
    }
  }, { once: true, signal: binding.lifetime.signal })
  return { ok: true, playing: !video.paused && !video.ended }
}

function controlPlayer(handle, action) {
  const binding = globalThis.__seansBinding
  if (binding?.handle !== handle || !['state', 'play', 'pause'].includes(action)) return null
  return binding.command(action)
}

function disconnectPlayer(handle) {
  if (globalThis.__seansBinding?.handle !== handle) return
  globalThis.__seansBinding.lifetime.abort()
  delete globalThis.__seansBinding
  navigator.mediaDevices.setCaptureHandleConfig({})
}

// Neither the web app nor a message payload supplies a tab or document ID.
async function runBound(binding, func, args) {
  const { tabId, documentId } = binding
  if (!Number.isInteger(tabId) || !documentId) return null
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] }, world: 'ISOLATED', func, args,
  })
  return injection?.documentId === documentId ? injection.result : null
}
