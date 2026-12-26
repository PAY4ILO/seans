import { zipSync, strToU8 } from 'fflate'
import { readFileSync } from 'node:fs'

export function extensionZip(){
  const files: Record<string,Uint8Array> = {}
  for(const name of ['manifest.json','bridge.js','trust.js','worker.js','popup.html','popup.js','popup.css','player.js']){
    files[name]=readFileSync(new URL('../extension/'+name,import.meta.url))
  }
  const site=process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL
  const manifest=JSON.parse(new TextDecoder().decode(files['manifest.json']))
  for (const address of [site, process.env.PAGES_URL]) {
    if(!address) continue
    const url=new URL(address)
    if (['localhost','127.0.0.1'].includes(url.hostname)) continue
    if(url.protocol!=='https:'||url.port||url.hostname.includes('*')||!/^[a-zA-Z0-9_/-]*$/.test(url.pathname)) {
      throw new Error('Для расширения нужен адрес HTTPS без нестандартного порта')
    }
    const pattern=url.origin+url.pathname.replace(/\/?$/, '/')+'*'
    if(!manifest.content_scripts[0].matches.includes(pattern)) manifest.content_scripts[0].matches.push(pattern)
  }
  files['manifest.json']=strToU8(JSON.stringify(manifest,null,2))
  return Buffer.from(zipSync(files))
}
