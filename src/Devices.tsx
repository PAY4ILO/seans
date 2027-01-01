import {useEffect, useRef, useState} from 'react'
import {Mic, Activity} from 'lucide-react'
import {Dialog} from './common'
import {relays} from './direct'
import {microphone, preferredMic} from './useVoice'

function Devices({close}:{close:()=>void}) {
  const [inputs,setInputs] = useState<MediaDeviceInfo[]>([])
  const [device,setDevice] = useState(preferredMic)
  const [status,setStatus] = useState('')
  const [online,setOnline] = useState<number>()
  const [checking,setChecking] = useState(false)
  const meter = useRef<HTMLMeterElement>(null)
  const [active,setActive] = useState(false)
  useEffect(()=>{
    let disposed = false
    const refresh = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        if(!disposed) setInputs(devices.filter(d=>d.kind==='audioinput' && d.deviceId && d.deviceId!=='default'))
      } catch { if(!disposed) setStatus('Нет доступа к списку устройств.') }
    }
    void refresh()
    navigator.mediaDevices?.addEventListener('devicechange',refresh)
    return ()=>{disposed=true; navigator.mediaDevices?.removeEventListener('devicechange',refresh)}
  },[active])
  useEffect(()=>{
    if(!active) return
    let disposed = false, timer = 0
    let stream: MediaStream|undefined, ctx: AudioContext|undefined
    async function sample(){
      try{
        ctx=new AudioContext()
        await ctx.resume()
        if(disposed) return
        stream=await navigator.mediaDevices.getUserMedia({audio:microphone(true),video:false})
        if(disposed){stream.getTracks().forEach(t=>t.stop());return}
        const analyser=ctx.createAnalyser()
        ctx.createMediaStreamSource(stream).connect(analyser)
        const samples=new Float32Array(analyser.fftSize)
        setStatus(stream.getAudioTracks()[0].label || 'Скажите пару слов')
        timer=window.setInterval(()=>{
          analyser.getFloatTimeDomainData(samples)
          if(meter.current) meter.current.value=Math.min(1,Math.sqrt(samples.reduce((sum,x)=>sum+x*x,0)/samples.length)*6)
        },60)
      }catch{if(!disposed){setActive(false);setStatus('Проверьте разрешение на микрофон и выбранное устройство.')}}
    }
    void sample()
    return ()=>{
      disposed=true
      clearInterval(timer)
      if(meter.current) meter.current.value=0
      stream?.getTracks().forEach(t=>t.stop())
      void ctx?.close()
    }
  },[active,device])
  useEffect(()=>{
    if(!checking) return
    let cancelled=false
    const sockets: WebSocket[]=[]
    const tasks=relays.map(url=>new Promise<number>(resolve=>{
      try {
        const ws=new WebSocket(url)
        sockets.push(ws)
        ws.onopen=()=>{resolve(1);ws.close()}
        ws.onerror=ws.onclose=()=>resolve(0)
      }catch{resolve(0)}
    }))
    const timeout=setTimeout(()=>sockets.forEach(ws=>ws.close()),5000)
    void Promise.all(tasks).then(values=>{
      if(!cancelled){setOnline(values.reduce((a,b)=>a+b,0));setChecking(false)}
    })
    return ()=>{cancelled=true;clearTimeout(timeout);sockets.forEach(ws=>ws.close())}
  },[checking])
  return <Dialog title="Звук и связь" close={close}>
    <div className="device-panel">
      <label htmlFor="seans-input">Микрофон</label>
      <select id="seans-input" className="field" value={device} onChange={e=>{
        const value=e.target.value
        try {localStorage.setItem('seans:input',value)} catch {setStatus('Не удалось сохранить устройство.');return}
        setDevice(value)
      }}>
        <option value="">Системный по умолчанию</option>
        {inputs.map((d,i)=><option key={d.deviceId} value={d.deviceId}>{d.label || 'Микрофон '+(i+1)}</option>)}
      </select>
      <meter ref={meter} aria-label="Уровень микрофона" min="0" max="1" />
      <p>{status || 'Разрешите доступ для выбора устройства. Проверка проходит на этом компьютере.'}</p>
      <button className="secondary" onClick={()=>{setStatus('');setActive(!active)}}><Mic/>{active?'Остановить проверку':'Проверить микрофон'}</button>
      <h3>Поиск участников</h3>
      <p>{!window.RTCPeerConnection?'На этом устройстве нет WebRTC.':checking?'Подключаемся к узлам…':
        online===undefined?'Проверим доступ к узлам, через которые участники находят друг друга.':
        online===0?'Узлы недоступны. Попробуйте другую сеть.':
        'Доступно узлов '+online+' из '+relays.length+'. Прямая связь проверяется при входе друга.'}</p>
      <button className="secondary" disabled={checking} onClick={()=>setChecking(true)}><Activity/>Проверить связь</button>
    </div>
  </Dialog>
}
export function DeviceButton(){
  const [show,setShow]=useState(false)
  return <>
    <button className="help-button" onClick={()=>setShow(true)}><Mic/>Звук и связь</button>
    {show&&<Devices close={()=>setShow(false)}/>}
  </>
}
