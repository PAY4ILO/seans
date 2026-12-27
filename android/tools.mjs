// Windows, Node.js 22.13+ and a local JDK. Downloads stay outside the checkout.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'

export const project = resolve(import.meta.dirname, '..')
export const cache = resolve(project, '../../work/android-tools')
const maven = 'https://dl.google.com/dl/android/maven2/com/android/tools/'
const dependencies = {
  aapt: [
    maven + 'build/aapt2/8.13.2-14304508/aapt2-8.13.2-14304508-windows.jar',
    '5dc730c3dc454b76d779a46036c06fd9c874039a31e22214434ecdbe64c3300a',
  ],
  d8: [
    maven + 'r8/8.13.25/r8-8.13.25.jar',
    '0d4f2f68c4fcbc9434eff122f41feb6fb1d98efd2faa530cec1abacab1cea03d',
  ],
  apksig: [
    maven + 'build/apksig/8.13.2/apksig-8.13.2.jar',
    'c070ed1394629d74641aa0906f60b2ffa1ee77e6366a1f93437f59717b1aeb89',
  ],
  platform: [
    'https://repo.maven.apache.org/maven2/org/robolectric/android-all/15-robolectric-14663667-2/android-all-15-robolectric-14663667-2.jar',
    '34ffc4b2ab328bb255d5e4752a20d50f815a739dbe4340b6819057b2f56cc132',
  ],
}

export async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function getTool([url, expected]) {
  const name = url.split('/').at(-1)
  const file = join(cache, name)
  if (existsSync(file)) {
    if (await sha256(file) !== expected) throw Error('Wrong checksum in local cache: ' + file)
    return file
  }
  console.log('Downloading', name)
  const response = await fetch(url, { signal: AbortSignal.timeout(300000) })
  if (!response.ok) throw Error(name + ' HTTP ' + response.status)
  const part = file + '.' + process.pid + '.part'
  try {
    await pipeline(response.body, createWriteStream(part, { flags: 'wx' }))
    if (await sha256(part) !== expected) throw Error('Wrong checksum for ' + name)
    renameSync(part, file)
  } finally { if (existsSync(part)) unlinkSync(part) }
  return file
}

export function run(command, args, cwd = cache, capture = false) {
  return execFileSync(command, args, {
    cwd, stdio: capture ? ['ignore','pipe','inherit'] : 'inherit', encoding: 'utf8', windowsHide: true,
  })
}

export async function prepare() {
  if (process.platform !== 'win32') throw Error('This build uses the Windows aapt2 executable.')
  const localJdks = join(homedir(), '.gradle', 'jdks')
  const candidates = [process.env.JAVA_HOME]
  if (existsSync(localJdks)) candidates.push(...readdirSync(localJdks).map(n => join(localJdks, n)))
  const jdk = candidates.find(path => path && existsSync(join(path, 'bin', 'javac.exe')))
  if (!jdk) throw Error('Set JAVA_HOME to your JDK directory.')
  mkdirSync(cache, { recursive: true })
  const jars = Object.fromEntries(await Promise.all(Object.entries(dependencies)
    .map(async ([name, spec]) => [name, await getTool(spec)])))
  const bin = join(jdk, 'bin')
  return {
    ...jars, jdk, javac: join(bin,'javac.exe'), java: join(bin,'java.exe'),
    keytool: join(bin,'keytool.exe'), jar: join(bin,'jar.exe'),
  }
}
