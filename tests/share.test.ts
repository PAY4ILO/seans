import test from 'node:test'
import assert from 'node:assert/strict'
import { adapt, configureSender, constraints, defaultQuality, initialLevel, profile, readNetwork } from '../src/shareQuality.ts'

test('Ограничения показа сохраняют пропорции и не превышают выбранный профиль', () => {
  for (const [height, width] of [[480,854], [720,1280], [1080,1920]] as const) {
    for (const fps of [30, 60] as const) {
      const q = {height, fps, auto:true}
      const options = constraints(q)
      assert.equal(options.width.max, width)
      assert.equal(options.height.max, height)
      assert.equal(options.frameRate.max, fps)
      for (let level = 0; level <= 3; level++) {
        const p = profile(q, level)
        assert.ok(p.fps <= fps && p.height <= height)
      }
    }
  }
})

test('Подстройка снижает качество только после устойчивых потерь и медленно восстанавливает', () => {
  const q = {height: 1080, fps: 60, auto: true} as const
  let state = adapt(q, initialLevel(), {loss:.1})
  assert.equal(state.level, 0)
  state = adapt(q, state, {loss:.1})
  assert.equal(state.level, 1)
  assert.equal(profile(q, state.level).height, 720)
  for (let i=0; i<4; i++) state = adapt(q, state, {loss:0, rtt:50})
  assert.equal(state.level, 1)
  state = adapt(q, state, {rtt:400})
  assert.equal(state.good, 0)
  state = adapt(q, state, {bandwidth:400000})
  assert.equal(state.level, 2)
  for (let i=0; i<10; i++) state = adapt(q, state, {loss:0, rtt:45, bandwidth:10000000})
  assert.equal(state.level, 0)
  assert.deepEqual(adapt({...q,auto:false}, {level:2, good:0, bad:1}, {loss:.5}), initialLevel())
})

test('Битрейт, разрешение и FPS настраиваются отдельно для получателя', async () => {
  const enc: RTCRtpEncodingParameters = {}
  let sent = false
  const sender = {
    getParameters: () => ({encodings:[enc]}),
    track:{ getSettings: () => ({width:1920, height:1080}) },
    setParameters: async () => { sent=true },
  } as unknown as RTCRtpSender
  await configureSender(sender, {...defaultQuality,height:1080}, 1)
  assert.ok(sent)
  assert.equal(enc.maxFramerate, 30)
  assert.equal(enc.scaleResolutionDownBy, 1.5)
  assert.equal(enc.maxBitrate, 2600000)
})

test('Из статистики WebRTC берётся текущая пара ICE и потери за интервал', () => {
  const pairs = new Map<string, unknown>([
    ['transport', {type:'transport', selectedCandidatePairId:'selected'}],
    ['old', {type:'candidate-pair', nominated:true, state:'succeeded', currentRoundTripTime:.1}],
    ['selected', {type:'candidate-pair', currentRoundTripTime:.032, localCandidateId:'ours', remoteCandidateId:'other'}],
    ['ours', {candidateType:'host',protocol:'udp'}],
    ['other', {candidateType:'relay'}],
    ['media', {type:'inbound-rtp',kind:'video', packetsReceived:1995, packetsLost:5, frameHeight:720,framesPerSecond:29}],
  ])
  const {network} = readNetwork(pairs as unknown as RTCStatsReport, false, {lost:3, received:1897})
  assert.equal(network.rtt, 32)
  assert.equal(network.loss,.02)
  assert.equal(network.fps,29)
  assert.equal(network.height,720)
  assert.equal(network.route,'WebRTC · TURN · UDP')
})
