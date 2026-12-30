// An invitation carries only the fingerprint. The private key remains on the
// creator's device. Never send the recovery key to a signaling service.
const curve = { name: 'ECDSA', namedCurve: 'P-256' }
const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' }
const encoder = new TextEncoder()
export type HostProof = { key: string; signature: string }

function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function decode(value: string) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
}

export function randomToken(size: number) {
  return encode(crypto.getRandomValues(new Uint8Array(size)).buffer)
}

async function fingerprint(rawKey: ArrayBuffer) {
  return encode(await crypto.subtle.digest('SHA-256', rawKey)).slice(0, 22)
}

export async function issueIdentity() {
  const pair = await crypto.subtle.generateKey(curve, true, ['sign', 'verify'])
  const id = await fingerprint(await crypto.subtle.exportKey('raw', pair.publicKey))
  const recoveryKey = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey))
  return {id, recoveryKey}
}

function payload(challenge: string) {
  return encoder.encode('seans-host-v1\n' + challenge)
}

export async function signHost(recoveryKey: string, challenge: string): Promise<HostProof> {
  const jwk: JsonWebKey = JSON.parse(recoveryKey)
  const privateKey = await crypto.subtle.importKey('jwk', jwk, curve, false, ['sign'])
  const {x, y, kty, crv} = jwk
  const publicKey = await crypto.subtle.importKey('jwk', {x, y, kty, crv}, curve, true, ['verify'])
  const signature = await crypto.subtle.sign(signatureAlgorithm, privateKey, payload(challenge))
  return {key: encode(await crypto.subtle.exportKey('raw', publicKey)), signature: encode(signature)}
}

export async function verifyHost(roomId: string, challenge: string, proof: HostProof): Promise<boolean> {
  try {
    if (typeof proof?.key !== 'string' || proof.key.length !== 87 ||
        typeof proof.signature !== 'string' || proof.signature.length !== 86) return false
    const key = decode(proof.key)
    if (await fingerprint(key.buffer) !== roomId) return false
    const publicKey = await crypto.subtle.importKey('raw', key, curve, false, ['verify'])
    return await crypto.subtle.verify(signatureAlgorithm, publicKey, decode(proof.signature), payload(challenge))
  } catch {
    return false
  }
}

export async function ownsRoom(roomId: string, recoveryKey: string) {
  if (typeof recoveryKey !== 'string' || recoveryKey.length > 1024) return false
  try {
    const challenge = randomToken(32)
    return await verifyHost(roomId, challenge, await signHost(recoveryKey, challenge))
  } catch {
    return false
  }
}

let pending = 0
export async function passwordDigest(password: string, previous?: string) {
  if (pending >= 4) throw new Error('Подождите немного и попробуйте снова.')
  pending++
  try {
    const salt = previous?.split('.')[0] ?? randomToken(16)
    const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
    const key = await crypto.subtle.deriveKey(
      {name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: encoder.encode(salt)},
      material, {name: 'HMAC', hash: 'SHA-256', length: 256}, false, ['sign','verify'],
    )
    const check = encoder.encode('seans-password-v1')
    if (previous) {
      return await crypto.subtle.verify('HMAC', key, decode(previous.split('.')[1]), check) ? previous : null
    }
    return salt + '.' + encode(await crypto.subtle.sign('HMAC', key, check))
  } finally {
    pending--
  }
}
