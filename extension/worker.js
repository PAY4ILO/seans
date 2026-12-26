importScripts('trust.js', 'player.js')

const unavailable = { ok: false, playing: false, error: 'Подключите видео заново через расширение на исходной вкладке.' }

async function control({ handle, action }, tabId) {
  const binding = (await chrome.storage.session.get(handle))[handle]
  if (!binding || binding.tabId === tabId) return unavailable
  let result
  try {
    result = await runBound(binding, controlPlayer, [handle, action])
  } catch { /* A closed or navigated tab has no matching document. */ }
  if (result) return result
  await chrome.storage.session.remove(handle)
  return unavailable
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 ||
      !allowedOrigins.includes(sender.origin) || !sender.url || !isCommand(message)) return false
  const url = new URL(sender.url)
  // sender.url can stay at the original document URL after history.pushState.
  // The isolated bridge checks the live path on every request.
  if (url.origin !== sender.origin) return false
  control(message, sender.tab.id).then(respond, () => respond(unavailable))
  return true
})

chrome.tabs.onRemoved.addListener(async tabId => {
  const entries = Object.entries(await chrome.storage.session.get(null))
  const keys = entries.filter(([, value]) => value.tabId === tabId).map(([handle]) => handle)
  if (keys.length) await chrome.storage.session.remove(keys)
})
