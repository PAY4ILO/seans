// Seans uses history.pushState to enter a room. Check the current location
// for every message instead of relying on the initial content-script URL.
if (window.top === window && allowedOrigins.includes(location.origin)) {
  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin ||
        !isRoom(location) || !isCommand(event.data)) return
    const { type, id, action, handle } = event.data
    const path = location.pathname
    let result
    try {
      result = await chrome.runtime.sendMessage({ type, id, action, handle })
    } catch { /* The extension may have been reloaded since the room opened. */ }
    if (location.pathname !== path) return
    const reply = {
      type: 'seans:result', id,
      ok: result?.ok === true, playing: result?.playing === true,
    }
    if (!reply.ok) reply.error = result?.error || 'Обновите страницу комнаты и подключите вкладку снова.'
    window.postMessage(reply, event.origin)
  })
}
