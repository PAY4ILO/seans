export const heights = [480, 720, 1080] as const
export type Quality = { height: typeof heights[number]; fps: 30 | 60; auto: boolean }
export const defaultQuality: Quality = { height: 720, fps: 30, auto: true }

export function readQuality(): Quality {
  try {
    const p = JSON.parse(localStorage.getItem('seans:quality') || 'null')
    if (p && heights.includes(p.height) && [30, 60].includes(p.fps) && typeof p.auto === 'boolean')
      return { height: p.height, fps: p.fps, auto: p.auto }
  } catch { /* storage is optional */ }
  return defaultQuality
}

export function constraints({height, fps}: Quality) {
  const width = Math.ceil(height * 8 / 9) * 2
  return {
    width: { ideal: width, max: width }, height: { ideal: height, max: height },
    frameRate: { ideal: fps, max: fps },
  }
}

export type Network = { rtt?: number; loss?: number; bandwidth?: number; route?: string; fps?: number; height?: number }
export type Received = { lost: number; received: number }

export function readNetwork(stats: RTCStatsReport, sending: boolean, previous?: Received) {
  const network: Network = {}
  let counts: Received | undefined
  let pairId: string | undefined
  stats.forEach(s => {
    if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId
    if (s.type === 'candidate-pair' && !pairId && s.nominated && s.state === 'succeeded') pairId = s.id
    if (s.kind !== 'video') return
    if (sending && s.type === 'remote-inbound-rtp') {
      if (typeof s.fractionLost === 'number') network.loss = Math.max(0, s.fractionLost)
      if (typeof s.roundTripTime === 'number') network.rtt = Math.round(s.roundTripTime * 1000)
    }
    if (s.type === (sending ? 'outbound-rtp' : 'inbound-rtp')) {
      network.fps = s.framesPerSecond
      network.height = s.frameHeight
      if (!sending) {
        counts = { lost: s.packetsLost, received: s.packetsReceived }
        const lost = Math.max(0, s.packetsLost - (previous?.lost ?? 0))
        const total = s.packetsReceived - (previous?.received ?? 0) + lost
        if (total > 0) network.loss = lost / total
      }
    }
  })
  const pair = pairId && stats.get(pairId)
  if (pair) {
    const local = stats.get(pair.localCandidateId)
    const remote = stats.get(pair.remoteCandidateId)
    const turn = local?.candidateType === 'relay' || remote?.candidateType === 'relay'
    network.route = (turn ? 'WebRTC · TURN' : 'WebRTC · напрямую') + (local?.protocol ? ' · ' + local.protocol.toUpperCase() : '')
    if (typeof pair.currentRoundTripTime === 'number') network.rtt = Math.round(pair.currentRoundTripTime * 1000)
    if (pair.availableOutgoingBitrate > 0) network.bandwidth = pair.availableOutgoingBitrate
  }
  return { network, counts }
}

// A per-viewer ceiling. The WebRTC encoder still performs its own congestion control.
// Requiring several stable samples prevents rapid switches when bandwidth fluctuates.
export type Adaptation = { level: number; good: number; bad: number }
export const initialLevel = (): Adaptation => ({level: 0, good: 0, bad: 0})
export function profile(q: Quality, level: number) {
  const i = heights.indexOf(q.height)
  const height = heights[Math.max(0, i - level)]
  const fps = level > i ? 20 : level ? 30 : q.fps
  const bitrate = level > i ? 550000 : ({480: 1200000, 720: 2600000, 1080: 5400000})[height] * (fps === 60 ? 1.6 : 1)
  return {height, fps, bitrate}
}

export function adapt(q: Quality, state: Adaptation, network: Network): Adaptation {
  if (!q.auto) return initialLevel()
  const {bandwidth, loss, rtt} = network
  const {level} = state
  const bitrate = profile(q, level).bitrate
  const bad = (loss ?? 0) > .04 || (rtt ?? 0) > 320 || (bandwidth !== undefined && bandwidth < bitrate * .57)
  const good = (loss ?? 0) < .015 && (rtt ?? 0) < 190 &&
    (bandwidth === undefined || bandwidth > bitrate * .94)
  if (bad) {
    if (state.bad < 1) return { level, bad: state.bad + 1, good: 0 }
    return { ...initialLevel(), level: Math.min(heights.indexOf(q.height) + 1, level + 1) }
  }
  if (good && level > 0) {
    if (state.good < 4) return { level, good: state.good + 1, bad: 0 }
    return { ...initialLevel(), level: level - 1 }
  }
  return { ...initialLevel(), level }
}

export async function configureSender(sender: RTCRtpSender, q: Quality, level: number) {
  const { bitrate, fps, height } = profile(q, level)
  const params = sender.getParameters()
  const encoding = params.encodings?.[0]
  if (!encoding || !sender.track) return
  const source = sender.track.getSettings()
  const size = Math.min(source.height || q.height, source.width || q.height)
  encoding.maxBitrate = bitrate
  encoding.maxFramerate = fps
  encoding.scaleResolutionDownBy = Math.max(1, size / height)
  params.degradationPreference = 'maintain-framerate'
  try {
    await sender.setParameters(params)
  } catch {
    // Older implementations may ignore or reject individual encoding controls.
    // Keep the negotiated stream and cap just the bitrate when possible.
    const fallback = sender.getParameters()
    if (fallback.encodings?.[0]) {
      fallback.encodings[0].maxBitrate = bitrate
      await sender.setParameters(fallback).catch(() => {})
    }
  }
}
