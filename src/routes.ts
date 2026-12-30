// GitHub Pages serves this project from a subdirectory and cannot rewrite
// nested routes. A query also avoids HTTP 404 on an invitation opened there.
export const home = import.meta.env.BASE_URL
export const direct = import.meta.env.VITE_DIRECT === '1'
export const server = location.origin
export const packaged = ['seans.invalid', 'appassets.androidplatform.net'].includes(location.hostname)
export const desktop = navigator.userAgent.includes('SeansWindows/')
export const pages = 'https://pay4ilo.github.io/seans/'
const roomParam = new URLSearchParams(location.search).get('room')
const pathId = location.pathname.slice(home.length).match(/^room\/([\w-]+)\/?$/)?.[1]
export const invitation = pathId || (roomParam && /^[\w-]{22}$/.test(roomParam) ? roomParam : undefined)
export const roomPath = (id: string) => home === '/' && !packaged && !direct ? '/room/' + id : home + '?room=' + id

export const inviteURL = (id: string) => packaged ? pages + '?room=' + id : location.origin + roomPath(id)
