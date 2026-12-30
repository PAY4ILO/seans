import type { Signal } from './protocol.ts'
import { IMAGE_LIMIT } from './protocol.ts'

export function validImage(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(IMAGE_LIMIT / 3) + 24) return false
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match || match[2].length % 4) return false
  const bytes = atob(match[2])
  if (bytes.length < 12 || bytes.length > IMAGE_LIMIT) return false
  if (match[1] === 'gif') return bytes.startsWith('GIF87a') || bytes.startsWith('GIF89a')
  if (match[1] === 'png') return bytes.startsWith('\x89PNG\r\n\x1a\n')
  if (match[1] === 'jpeg') return bytes.startsWith('\xff\xd8\xff')
  return bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP'
}

// WebRTC transports deliver ArrayBuffer, Socket.IO on Node delivers Uint8Array.
export function isBinary(value: unknown) {
  return value instanceof ArrayBuffer || value instanceof Uint8Array
}

export function readSignal(signal: Signal): Signal | null {
  if (!signal || typeof signal !== 'object') return null
  if ('description' in signal) {
    const description = signal.description
    if ((description?.type !== 'offer' && description?.type !== 'answer') ||
        typeof description.sdp !== 'string' || !description.sdp || description.sdp.length > 65536) return null
    return { description: { type: description.type, sdp: description.sdp } }
  }
  if (!signal.candidate) return null
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = signal.candidate
  if (typeof candidate !== 'string' || candidate.length > 2048 ||
      (sdpMid != null && typeof sdpMid !== 'string') ||
      (sdpMLineIndex != null && !Number.isInteger(sdpMLineIndex)) ||
      (usernameFragment != null && typeof usernameFragment !== 'string')) return null
  return { candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } }
}
