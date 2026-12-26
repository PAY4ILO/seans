import { zipSync, strToU8 } from 'fflate'
import { readFileSync } from 'node:fs'

export function extensionZip(){
  const files: Record<string,Uint8Array> = {}
  for(const name of ['manifest.json','bridge.js','trust.js','worker.js','popup.html','popup.js','popup.css','player.js']){
    files[name]=readFileSync(new URL('../extension/'+name,import.meta.url))
  }
  const site=process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL
  if(site){
    const url=new URL(site)
    if(url.protocol!=='https:'||url.port||url.hostname.includes('*'))throw new Error('PUBLIC_ORIGIN должен быть адресом HTTPS без нестандартного порта')
    const manifest=JSON.parse(new TextDecoder().decode(files['manifest.json']))
    const pattern=url.origin+'/*'
    manifest.content_scripts[0].matches.push(pattern)
    files['manifest.json']=strToU8(JSON.stringify(manifest,null,2))
  }
  return Buffer.from(zipSync(files))
}
