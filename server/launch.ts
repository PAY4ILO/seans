import { execFile } from 'node:child_process'
import { createWatchServer } from './server.ts'
const url = 'http://127.0.0.1:3000/'
function open() { execFile('rundll32.exe',['url.dll,FileProtocolHandler',url]) }
const online = await fetch(url+'healthz').then(r=>r.json()).catch(()=>null)
if (online?.service==='seans') open()
else {
  createWatchServer().httpServer.listen(3000,'127.0.0.1',()=>{
    console.log('Сеанс · '+url+'   Для остановки нажмите Ctrl+C.')
    open()
  })
}
