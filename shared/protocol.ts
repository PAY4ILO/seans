import type { Socket } from 'socket.io-client'

export type Media = { id: string; name: string; duration: number | null } & (
  | { kind: 'url'; url: string; hls?: boolean }
  | { kind: 'local' }
  | { kind: 'screen'; remote: boolean }
)
export type Source = { kind: 'url'; url: string; hls?: boolean } | { kind: 'local'; name: string; duration: number } | { kind: 'screen' }
export type Player = { media: Media | null; playing: boolean; position: number; updatedAt: number }
export type Member = {
  id: string; name: string; ready: boolean; duration: number | null
  voiceId: string | null; muted: boolean; canPause: boolean
}
export type Message = { id: string; senderId: string; name: string; text: string; at: number }
export type Room = { id: string; hostId: string; members: Member[]; player: Player }
export type Session = {
  room: Room; selfId: string; token: string; messages: Message[]; now: number; iceServers: RTCIceServer[]
}
export type Result<T = void> = { ok: true; data: T } | { ok: false; error: string }
export type Ack<T = void> = (result: Result<T>) => void
export type Signal = { description: RTCSessionDescriptionInit } | { candidate: RTCIceCandidateInit }
export type Watch = { mediaId: string; attempt: string }
export type RelayPart = Watch & { data: ArrayBuffer; mime?: string; error?: boolean }
export type Action = { mediaId: string } & ({ action: 'play' | 'pause' } | { action: 'seek'; position: number })

export interface ClientEvents {
  create: (input: {name: string}, ack: Ack<Session>) => void
  join: (input: {roomId: string; name: string; token?: string}, ack: Ack<Session>) => void
  leave: (ack: Ack) => void
  clock: (ack: (now: number) => void) => void
  source: (input: Source, ack: Ack<Media>) => void
  control: (input: Action, ack: Ack) => void
  ready: (input: {mediaId: string; duration: number | null}, ack: Ack) => void
  transfer: (input: {memberId: string}, ack: Ack) => void
  permission: (input: {memberId: string; canPause: boolean}, ack: Ack) => void
  'share:state': (input: {mediaId: string; enabled: boolean; playing: boolean}, ack: Ack) => void
  chat: (input: {text: string}, ack: Ack) => void
  'share:watch': (input: Watch, ack: Ack) => void
  'share:relay': (input: Watch, ack: Ack) => void
  'share:cancel': (input: Watch) => void
  'share:part': (input: RelayPart & {to: string}) => void
  'share:signal': (input: Watch & {to: string; data: Signal}) => void
  'share:stop': (input: {mediaId: string}, ack: Ack) => void
  'share:ready': (input: {mediaId: string; ready: boolean}, ack: Ack) => void
  'voice:join': (ack: Ack<{voiceId: string}>) => void
  'voice:leave': (ack: Ack) => void
  'voice:mute': (input: {muted: boolean}, ack: Ack) => void
  'voice:signal': (input: {to: string; voiceId: string; data: Signal}) => void
  'voice:relay': (input: {to: string; voiceId: string}, ack: Ack) => void
  'voice:audio': (input: {voiceId: string; data: ArrayBuffer}) => void
}

export interface ServerEvents {
  'share:command': (input: {mediaId: string; action: 'play' | 'pause'}, ack: Ack<{playing: boolean}>) => void
  'share:watch': (input: Watch & {from: string}) => void
  'share:relay': (input: Watch & {from: string}) => void
  'share:cancel': (input: Watch & {from: string}) => void
  'share:part': (input: RelayPart) => void
  'share:signal': (input: Watch & {from: string; data: Signal}) => void
  room: (room: Room) => void
  message: (message: Message) => void
  'voice:signal': (input: {from: string; voiceId: string; data: Signal}) => void
  'voice:relay': (input: {from: string; voiceId: string}) => void
  'voice:audio': (input: {from: string; voiceId: string; data: ArrayBuffer}) => void
  replaced: () => void
}
export type Connection = Socket<ServerEvents, ClientEvents>
