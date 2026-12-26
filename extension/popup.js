const bind = document.querySelector('#bind')
const disconnect = document.querySelector('#disconnect')
const status = document.querySelector('#status')
const storage = chrome.storage.session

function show(message, tone = '', connected = false) {
  status.textContent = message
  status.dataset.tone = tone
  bind.textContent = connected ? 'Подключить заново' : 'Подключить видео'
  disconnect.hidden = !connected
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (!Number.isInteger(tab?.id)) throw new Error('Вкладка не найдена')
  return tab.id
}

async function existing(tabId) {
  const entries = Object.entries(await storage.get(null))
  return entries.filter(([, value]) => value.tabId === tabId)
}

async function connect() {
  const tabId = await activeTab()
  const old = await existing(tabId)
  // Store the exact target before publishing a handle. The first state
  // request can otherwise race capturehandlechange on the watching tab.
  const [target] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: () => true,
  })
  if (!target?.documentId) throw new Error('Документ не найден')
  const handle = 'seans-' + crypto.randomUUID()
  const binding = { tabId, documentId: target.documentId }
  await storage.set({ [handle]: binding })
  try {
    const result = await runBound(binding, bindPlayer, [handle, allowedOrigins])
    if (!result?.ok) {
      await storage.remove(handle)
      show(result?.error || 'Откройте страницу с видео и попробуйте снова.', 'error', old.length > 0)
      return
    }
    if (old.length) await storage.remove(old.map(([key]) => key))
    show('Видео подключено. Вернитесь в комнату.', 'ok', true)
  } catch (error) {
    await storage.remove(handle)
    throw error
  }
}

async function revoke() {
  const bindings = await existing(await activeTab())
  for (const [handle, target] of bindings) {
    await storage.remove(handle)
    try { await runBound(target, disconnectPlayer, [handle]) } catch { /* The document is gone. */ }
  }
  show('Управление отключено. Показ вкладки можно завершить из комнаты.')
}

async function inspect() {
  const bindings = await existing(await activeTab())
  for (const [handle, target] of bindings) {
    const result = await runBound(target, controlPlayer, [handle, 'state']).catch(() => null)
    if (!result) { await storage.remove(handle); continue }
    if (!result.ok) show(result.error, 'error', true)
    else show(result.playing ? 'Видео подключено и играет' : 'Видео подключено и стоит на паузе', 'ok', true)
    return
  }
}

async function run(action) {
  bind.disabled = disconnect.disabled = true
  try {
    await action()
  } catch {
    show('Нет доступа к этой странице. Откройте расширение во вкладке с фильмом и попробуйте снова.', 'error', !disconnect.hidden)
  } finally {
    bind.disabled = disconnect.disabled = false
  }
}

bind.addEventListener('click', () => run(connect))
disconnect.addEventListener('click', () => run(revoke))
void run(inspect)
