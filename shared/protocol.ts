import type { Socket } from 'socket.io-client'

export const AVATARS = ['🍿', '🐱', '🦊', '🐼', '🐸', '🐙', '👾', '🤖', '🪐', '🎬', '🐧', '🦉']
export const REACTIONS = ['❤️', '😂', '🔥', '👏', '😮', '😭', '🍿', '👍']
export const IMAGE_LIMIT = 512 * 1024

export type Media = { id: string; name: string; duration: number | null } & (
  | { kind: 'url'; url: string; hls?: boolean }
  | { kind: 'local' }
  | { kind: 'screen'; remote: boolean }
)
export type Source = { kind: 'url'; url: string; hls?: boolean } | { kind: 'local'; name: string; duration: number } | { kind: 'screen' }
export type Player = { media: Media | null; playing: boolean; position: number; updatedAt: number }
export type Member = {
  id: string; name: string; avatar: string; ready: boolean; confirmed: boolean; duration: number | null
  voiceId: string | null; muted: boolean
} & Permissions
export type Permissions = { canPause: boolean; canSeek: boolean; canShare: boolean; canManage: boolean }
export type Message = { id: string; senderId: string; name: string; avatar: string; text: string; image?: string; at: number }

// Keep the join acknowledgement small. Base64 is ASCII. Every UTF-16 code
// unit contributes at most three UTF-8 bytes, plus bounded sender metadata.
export function appendMessage(messages: Message[], message: Message) {
  const next = [...messages.slice(-99), message]
  let bytes = 0
  for (let i = next.length - 1; i >= 0; i--) {
    bytes += 256 + 3 * next[i].text.length + (next[i].image?.length ?? 0)
    if (bytes > 2.5 * 1024 * 1024) return next.slice(i + 1)
  }
  return next
}

export type QueueItem = { id: string; name: string; url: string; hls?: boolean; votes: string[] }
export type Share = { media: Extract<Media, {kind: 'screen'}>; ownerId: string; playing: boolean }
export type Room = {
  id: string; hostId: string; members: Member[]; player: Player; shares: Share[]
  title: string; persistent: boolean; protected: boolean; queue: QueueItem[]; waitForAll: boolean
}
export type Create = { name: string; avatar?: string; title?: string; password?: string; persistent?: boolean }
export type Join = { name: string; avatar?: string; roomId: string; token?: string; password?: string }
export type Reopen = { name: string; avatar?: string; roomId: string; recoveryKey: string }
export type Restore = Create & {roomId: string; recoveryKey: string; waitForAll: boolean; queue: QueueItem[]; player: Player}
export type Session = {
  room: Room; selfId: string; token: string; messages: Message[]; now: number; iceServers: RTCIceServer[]
  recoveryKey?: string
}
export type Result<T = void> = { ok: true; data: T } | { ok: false; error: string }
export type Ack<T = void> = (result: Result<T>) => void
export type Signal = { description: RTCSessionDescriptionInit } | { candidate: RTCIceCandidateInit }
export type Watch = { mediaId: string; attempt: string }
export type RelayPart = Watch & { data: ArrayBuffer; mime?: string; error?: boolean }
export type Action = { mediaId: string } & ({ action: 'play' | 'pause' } | { action: 'seek'; position: number })

export interface ClientEvents {
  create: (input: Create, ack: Ack<Session>) => void
  reopen: (input: Reopen, ack: Ack<Session>) => void
  restore: (input: Restore, ack: Ack<Session>) => void
  join: (input: Join, ack: Ack<Session>) => void
  leave: (ack: Ack) => void
  clock: (ack: (now: number) => void) => void
  source: (input: Source, ack: Ack<Media>) => void
  control: (input: Action, ack: Ack) => void
  ready: (input: {mediaId: string; duration: number | null}, ack: Ack) => void
  transfer: (input: {memberId: string}, ack: Ack) => void
  permission: (input: {memberId: string} & Partial<Permissions>, ack: Ack) => void
  kick: (input: {memberId: string}, ack: Ack) => void
  'queue:add': (input: {url: string; hls?: boolean}, ack: Ack) => void
  'queue:vote': (input: {id: string}, ack: Ack) => void
  'queue:remove': (input: {id: string}, ack: Ack) => void
  'queue:next': (ack: Ack) => void
  waitForAll: (input: {enabled: boolean}, ack: Ack) => void
  confirm: (input: {mediaId: string; confirmed: boolean}, ack: Ack) => void
  reaction: (input: {emoji: string}, ack: Ack) => void
  'share:state': (input: {mediaId: string; enabled: boolean; playing: boolean}, ack: Ack) => void
  chat: (input: {text: string; image?: string}, ack: Ack) => void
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
  reaction: (input: {memberId: string; emoji: string}) => void
  kicked: () => void
  'voice:signal': (input: {from: string; voiceId: string; data: Signal}) => void
  'voice:relay': (input: {from: string; voiceId: string}) => void
  'voice:audio': (input: {from: string; voiceId: string; data: ArrayBuffer}) => void
  replaced: () => void
}
export type Connection = Socket<ServerEvents, ClientEvents>
