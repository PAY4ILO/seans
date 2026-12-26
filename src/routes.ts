// GitHub Pages serves this project from a subdirectory and cannot rewrite
// nested routes. A query also avoids HTTP 404 on an invitation opened there.
export const home = import.meta.env.BASE_URL
export const server = import.meta.env.VITE_ROOM_SERVER?.trim() || location.origin
const roomParam = new URLSearchParams(location.search).get('room')
const pathId = location.pathname.slice(home.length).match(/^room\/([\w-]+)\/?$/)?.[1]
export const invitation = pathId || (roomParam && /^[\w-]{22}$/.test(roomParam) ? roomParam : undefined)
export const roomPath = (id: string) => home === '/' ? '/room/' + id : home + '?room=' + id
