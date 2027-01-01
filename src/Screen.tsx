import {MovieControls} from './Movie'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Pause, Play, Download, PanelsTopLeft, PictureInPicture2, Monitor, Volume2, VolumeX } from 'lucide-react'
import { LiveView, Mirror, useFit, useFloatView, useScreenWindow } from './LiveView'
import { androidApp, mobile } from './androidCapture'
import { ShareButtons, ShareSettings, ShareStats } from './ShareControls'
import { ReactionLayer } from './Reactions'
export { ShareButtons, ShareSettings }
import type { Room, ServerEvents } from '../shared/protocol'
import type { TabShare } from './useTabShare'
import { Dialog, type Notice } from './common'
import { socket, request } from './connection'

export function Install({close}:{close:()=>void}) {
  const edge = navigator.userAgent.includes('Edg/')
  return <Dialog title="Установить расширение" close={close}>
    <p>Только для ведущего. Расширение позволяет ставить на паузу видео на исходном сайте. Сам показ работает и без него.</p>
    <a className="primary full zip" href={import.meta.env.BASE_URL + 'seans-extension.zip'} download><Download/>Скачать ZIP</a>
    <ol className="guide">
      <li>Распакуйте архив в отдельную папку.</li>
      <li>Откройте в адресной строке <strong>{edge ? 'edge://extensions' : 'chrome://extensions'}</strong> и включите режим разработчика.</li>
      <li>Нажмите «Загрузить распакованное расширение» и выберите папку с manifest.json.</li>
      <li>Обновите комнату. На вкладке с фильмом запустите видео, откройте расширение и нажмите «Подключить видео». Покажите эту вкладку со звуком.</li>
    </ol>
    <p>Подходит для доступных HTML5-плееров. Защищённое видео и плееры внутри сторонних фреймов могут не работать.</p>
  </Dialog>
}

function bridge(handle:string,action:string):Promise<boolean>{
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID()
    const timer=setTimeout(()=>finish('Расширение не отвечает.'),2600)
    function finish(error?:string,playing=false){
      clearTimeout(timer)
      window.removeEventListener('message',onMessage)
      if(error) reject(new Error(error))
      else resolve(playing)
    }
    function onMessage(e:MessageEvent){
      if(e.source!==window || e.origin!==location.origin || e.data?.type!=='seans:result' || e.data.id!==id)return
      finish(e.data.ok?undefined:e.data.error||'Плеер не подключён',e.data.playing===true)
    }
    window.addEventListener('message',onMessage)
    window.postMessage({type:'seans:command',handle,action,id},location.origin)
  })
}

type Track=MediaStreamTrack & { getCaptureHandle?:()=>{handle:string}|null }
function useRemote(track:Track|undefined,mediaId:string){
  useEffect(()=>{
    if(!track)return
    let disposed=false, last='',revision=0
    const handle=()=>track.readyState==='live'?track.getCaptureHandle?.()?.handle:''
    function report(enabled:boolean,playing:boolean){
      const key=String(enabled)+playing
      if(disposed||last===key||!socket.connected)return
      last=key
      socket.timeout(5000).emit('share:state',{mediaId,enabled,playing},err=>{if(err)last=''})
    }
    async function poll(){
      const code=handle(), n=++revision
      if(!code?.startsWith('seans-'))return report(false,false)
      try{
        const playing=await bridge(code,'state')
        if(n===revision&&code===handle())report(true,playing)
      }catch{if(n===revision)report(false,false)}
    }
    const command:ServerEvents['share:command']=async(input,ack)=>{
      const code=handle()
      if(!code||input.mediaId!==mediaId||!['play','pause'].includes(input.action))return ack({ok:false,error:'Плеер недоступен.'})
      revision++
      try{
        const playing=await bridge(code,input.action)
        if(disposed||handle()!==code)throw Error('Показ завершён.')
        revision++
        last=String(true)+playing
        ack({ok:true,data:{playing}})
      }catch(e){ack({ok:false,error:(e as Error).message})}
    }
    socket.on('share:command',command)
    track.addEventListener('capturehandlechange',poll)
    const timer=setInterval(poll,1300)
    void poll()
    return ()=>{disposed=true;clearInterval(timer);socket.off('share:command',command);track.removeEventListener('capturehandlechange',poll)}
  },[track,mediaId])
}

export function Screen({room,share,allowed,notify,install}:{room:Room;host:boolean;share:TabShare;allowed:boolean;notify:Notice;install:()=>void}){
  const {media,playing}=share.selected
  const video=useRef<HTMLVideoElement>(null)
  const [blocked,setBlocked]=useState(false)
  const [started,setStarted]=useState(false)
  const [muted,setMuted]=useState(false)
  const [volume,setVolume]=useState(1)
  const view=useFit()
  const {popup,show}=useScreenWindow(notify)
  const pip=useFloatView(video,notify)
  const [busy,setBusy]=useState(false)
  const {stream,error,relayURL,preview,own}=share
  useRemote(own&&!share.screen?share.capture?.getVideoTracks()[0]:undefined,own?.media.id??'')
  const linked=media.remote
  const start=()=>video.current?.play().then(()=>setBlocked(false)).catch(()=>setBlocked(true))
  useEffect(()=>{if(video.current)video.current.volume=volume},[volume])
  useEffect(()=>{
    const el=video.current!
    let active=true
    setBlocked(false)
    setStarted(false)
    if(relayURL)el.src=relayURL
    else el.srcObject=stream
    if(stream||relayURL)void el.play().catch(e=>{
      if(!active)return
      if(relayURL && e.name!=='NotAllowedError')share.relayError()
      else setBlocked(true)
    })
    const timer=window.setTimeout(()=>{
      if(preview||el.videoWidth)return
      if(relayURL)share.relayError()
      else if(stream)share.useRelay()
    },12000)
    return ()=>{
      active=false
      el.playbackRate=1
      clearTimeout(timer)
      el.srcObject=null
      if(relayURL){el.removeAttribute('src');el.load()}
    }
  },[stream,relayURL])
  // Keep the live window close to the latest frames after a background tab,
  // network hiccup or an autoplay prompt left open for several seconds.
  useEffect(()=>{
    if(!relayURL)return
    const el=video.current!
    const timer=window.setInterval(()=>{
      if(!el.paused&&el.buffered.length){
        const ranges=el.buffered
        const start=ranges.start(ranges.length-1)
        const end=ranges.end(ranges.length-1)
        const lead=end-el.currentTime
        const stalled=el.readyState<3 && el.currentTime<start && end-start>0.25
        if((lead>1.4||stalled) && !el.seeking)el.currentTime=Math.max(start,end-0.45)
        el.playbackRate=lead>0.7?1.05:lead<0.38?1:el.playbackRate
      }
    },350)
    return ()=>clearInterval(timer)
  },[relayURL])
  function ready(value:boolean){
    if(!preview&&socket.connected)socket.timeout(4000).emit('share:ready',{mediaId:media.id,ready:value},()=>{})
  }
  useEffect(()=>{if(!stream&&!relayURL)ready(false)},[stream,relayURL])
  async function toggle(){
    setBusy(true)
    try{await request(socket.timeout(5500).emitWithAck('control',{mediaId:media.id,action:playing?'pause':'play'}))}
    catch(e){notify((e as Error).message)}
    finally{setBusy(false)}
  }
  const controls=<>
    {linked&&<button className="icon" data-testid="tab-toggle" disabled={(!preview&&!allowed)||busy} title={playing?'Пауза':'Воспроизвести'} onClick={toggle}>{playing?<Pause/>:<Play/>}</button>}
    {!preview&&<>
      <button className="icon" title={muted?'Включить звук':'Выключить звук'} aria-label="Звук показа"
        aria-pressed={!muted} onClick={()=>setMuted(!muted)}>{muted||!volume?<VolumeX/>:<Volume2/>}</button>
      <input type="range" min="0" max="1" value={volume} step=".01" className="volume" aria-label="Громкость"
        style={{'--progress': volume*100+'%'} as React.CSSProperties}
        onChange={e=>{setVolume(Number(e.target.value));setMuted(false)}}/>
    </>}
  </>
  const overlay=error?<div className="stage-overlay"><p>{error}</p><button className="secondary" data-testid="share-retry" onClick={share.retry}>Подключиться снова</button></div>
    :blocked?<div className="stage-overlay"><button data-testid="start-viewing" className="primary" onClick={start}>Начать просмотр</button></div>
    :!started&&!preview?<div className="stage-overlay">{share.viaServer?'Подключаем видео через узел комнаты…':'Подключаемся к трансляции…'}</div>:null
  return <>
    {share.shares.length>1&&<div className="cast-switch" role="group" aria-label="Выбор демонстрации">
      {share.shares.map(s=><button key={s.media.id} aria-pressed={s.media.id===media.id}
        onClick={()=>share.select(s.media.id)} data-testid="select-share"><Monitor/>
        <span className="truncate">{s===own?'Мой экран':room.members.find(m=>m.id===s.ownerId)?.name}</span>
      </button>)}
    </div>}
    <LiveView {...view} controls={controls}>
      <video playsInline muted={preview||muted} ref={video} style={{objectFit:view.fit}} onPlaying={()=>{setStarted(true);ready(true)}}
        onError={()=>{if(relayURL)share.relayError()}} />
      {overlay}
      <ReactionLayer />
    </LiveView>
    {popup&&!popup.closed&&createPortal(<LiveView {...view} detached controls={controls}>
      <Mirror source={video} stream={stream} relayURL={relayURL} fit={view.fit}/>
      {overlay}
      <ReactionLayer />
    </LiveView>,popup.document.body)}
    {share.movie && <MovieControls source={share.movie}/>}
    <div className="media-bar live-bar"><div className="soft" data-testid="share-status">{share.status}{linked?' · '+(playing?'Идёт видео':'Пауза'):''}</div>
      {pip.supported&&(!androidApp||!own)&&<button className="secondary" data-testid="share-pip"
        onClick={pip.toggle} disabled={!started&&!pip.floating} aria-pressed={pip.floating}
        title="Измените размер окна, потянув за край"><PictureInPicture2/>{pip.floating?'Вернуть в комнату':'Поверх окон'}</button>}
      {!preview&&!mobile&&<button className="secondary" data-testid="share-popout" onClick={show} disabled={!started&&!popup}
        title="Перетащите окно на второй монитор и дважды нажмите на видео"><PanelsTopLeft/>{popup?'Показать окно':'В отдельное окно'}</button>}
      {!preview&&!share.viaServer&&<button className="positive" data-testid="via-server" onClick={share.useRelay}>Смотреть через узел комнаты</button>}
      {!preview&&relayURL&&<button className="positive" onClick={share.retry}>Попробовать напрямую</button>}
      {(share.canShare||own)&&<ShareButtons share={share} connected={share.connected}/>}
    </div>
    <ShareStats share={share} video={video}/>
    {share.canShare&&<ShareSettings share={share}/>}
    {own&&!share.movie&&!share.hasAudio&&<div className="warning" data-testid="share-no-audio">Видео без звука. Включите передачу аудио при выборе источника, если она доступна.</div>}
    {own&&!share.screen&&!own.media.remote&&<div className="soft">Для общей паузы подключите видео через значок расширения на вкладке с фильмом. <button className="positive" onClick={install}>Установить расширение</button></div>}
  </>
}
