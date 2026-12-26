import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Player } from '../shared/protocol'
import { request, serverNow, socket } from './connection'
import type { Notice } from './common'
import { hlsLive, hlsUnavailable, invalidDuration, mediaProblem } from './mediaSource'

export function currentPosition(player: Player) {
  const elapsed = player.playing ? Math.max(0, serverNow() - player.updatedAt) / 1000 : 0
  return Math.min(player.media?.duration ?? Infinity, player.position + elapsed)
}

export function usePlayback(
  ref: RefObject<HTMLVideoElement | null>, player: Player, local: File | null,
  connected: boolean, notify: Notice,
) {
  const mediaId = player.media?.id
  const url = player.media?.kind === 'url' ? player.media.url : ''
  const hls = player.media?.kind === 'url' && (player.media.hls || /\.m3u8$/i.test(url.split(/[?#]/, 1)[0]))
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [duration, setDuration] = useState(0)
  const [loading, setLoading] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const needsClick = useRef(false)
  const playback = useRef(player)
  playback.current = player

  const align = useCallback((force = false, timelineChanged = false) => {
    const el = ref.current
    const state = playback.current
    if (!el || !connected || !state.media || el.readyState < 1 || !Number.isFinite(el.duration) || el.error) return
    const target = Math.min(el.duration, currentPosition(state))
    const drift = target - el.currentTime
    const gap = Math.abs(drift)
    const play = state.playing && target < el.duration
    if (!play) {
      el.pause()
      needsClick.current = false
      setBlocked(false)
    }
    // Large gaps follow a seek or a stalled download. Correct ordinary clock
    // jitter by at most 5%, without repeatedly resetting the media decoder.
    if (force || (timelineChanged && gap > 0.045) || (!el.seeking && gap > (play ? 1.1 : 0.045))) {
      if (gap > 0.012) el.currentTime = target
      el.playbackRate = 1
    } else {
      el.playbackRate = play && gap > 0.09 ? 1 + Math.max(-0.05, Math.min(0.05, drift / 5)) : 1
    }
    if (play && el.paused && (!needsClick.current || force)) {
      needsClick.current = false
      setBlocked(false)
      const src = el.src
      void el.play().catch(e => {
        if (el.src !== src || !playback.current.playing || e.name === 'AbortError' || el.error) return
        needsClick.current = true
        setBlocked(true)
      })
    }
  }, [ref, connected])

  useEffect(() => {
    const el = ref.current!
    setDuration(0)
    setError('')
    setBlocked(false)
    needsClick.current = false
    const src = local ? URL.createObjectURL(local) : url
    setLoading(Boolean(src))
    if (!src) return
    let deadline: number
    let active = true
    let engine: import('hls.js').default | undefined
    function fail(message: string) {
      if (!active) return
      active = false
      loaded()
      engine?.stopLoad()
      setDuration(0)
      setError(message)
    }
    function waiting() {
      if (!active) return
      setLoading(true)
      clearTimeout(deadline)
      deadline = window.setTimeout(() => {
        fail(hls ? hlsUnavailable : 'Видео слишком долго загружается. Проверьте соединение и доступ к файлу.')
      }, 22000)
    }
    function loaded() {
      clearTimeout(deadline)
      setLoading(false)
    }
    function metadata() {
      if (!active) return
      if (!Number.isFinite(el.duration) || el.duration <= 0 || el.duration > 604800 || !el.videoWidth) {
        // MediaSource may emit loadedmetadata before the first video frame.
        if (hls && el.readyState < 3) return
        fail(hls && el.duration === Infinity ? hlsLive : invalidDuration)
        return
      }
      setError('')
      setDuration(el.duration)
    }
    function failed() {
      fail(hls && el.error?.code !== 3 ? hlsUnavailable : mediaProblem(el, Boolean(local)))
    }
    async function openPlaylist() {
      // Some Chromium builds advertise partial native HLS support. Use MSE
      // there and prefer native playback on devices with ManagedMediaSource.
      const native = el.canPlayType('application/vnd.apple.mpegurl')
      if (native && 'ManagedMediaSource' in window) {
        el.src = src
        return
      }
      const { default: Hls } = await import('hls.js')
      if (!active) return
      if (!Hls.isSupported()) {
        if (native) el.src = src
        else fail('Браузер не поддерживает HLS. Выберите другой источник или покажите вкладку.')
        return
      }
      engine = new Hls({ backBufferLength: 30 })
      engine.on(Hls.Events.LEVEL_LOADED, (_, { details }) => {
        if (details.live) fail(hlsLive)
      })
      engine.on(Hls.Events.ERROR, (_, { fatal, type }) => {
        if (!fatal) return
        fail(type === Hls.ErrorTypes.MEDIA_ERROR
          ? 'Не удалось декодировать запись HLS. Проверьте формат и кодеки видео.'
          : hlsUnavailable)
      })
      engine.attachMedia(el)
      engine.loadSource(src)
    }
    el.addEventListener('loadedmetadata', metadata)
    if (hls) el.addEventListener('canplay', metadata)
    el.addEventListener('error', failed)
    el.addEventListener('waiting', waiting)
    el.addEventListener('canplay', loaded)
    el.addEventListener('playing', loaded)
    waiting()
    if (hls) void openPlaylist().catch(() => fail(hlsUnavailable))
    else el.src = src
    return () => {
      active = false
      clearTimeout(deadline)
      el.removeEventListener('loadedmetadata', metadata)
      el.removeEventListener('canplay', metadata)
      el.removeEventListener('error', failed)
      el.removeEventListener('waiting', waiting)
      el.removeEventListener('canplay', loaded)
      el.removeEventListener('playing', loaded)
      el.pause()
      engine?.destroy()
      el.removeAttribute('src')
      el.load()
      if (local) URL.revokeObjectURL(src)
    }
  }, [mediaId, url, hls, local, retry, ref])

  useEffect(() => {
    if (!connected || !mediaId || (!duration && !error) || (duration && !ref.current?.readyState)) return
    let active = true
    void request(socket.timeout(6000).emitWithAck('ready', { mediaId, duration: error ? null : duration }))
      .catch(err => { if (active) notify(err.message) })
    return () => { active = false }
  }, [duration, error, connected, mediaId, notify])

  useEffect(() => {
    if (!connected || error || !duration) { ref.current?.pause(); return }
    // A new timestamp signals a deliberate room action or the initial snapshot.
    align(false, true)
    const timer = window.setInterval(align, 650)
    const refresh = () => align()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [connected, duration, error, ref, align, player.updatedAt, player.playing, player.position])

  return { duration, loading, blocked, error, align, retry: () => setRetry(n => n + 1) }
}
