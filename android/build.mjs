import { randomBytes } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cache, prepare, project, run, sha256 } from './tools.mjs'

// Keep signing secrets outside the repository. Never put passwords in arguments
// or environment variables. Only keytool and the signing helper read the file.
function signingKey(keytool) {
  const dir = resolve(process.env.SEANS_SIGNING_DIR || join(cache, '../signing-private'))
  if (!existsSync(dir)) mkdirSync(dir)
  if (lstatSync(dir).isSymbolicLink()) throw Error('Refusing to use a linked signing directory.')
  const sid = run('whoami.exe', ['/user','/fo','csv','/nh'], cache, true).match(/S-1-[\d-]+/)?.[0]
  if (!sid) throw Error('Could not identify current Windows user.')
  run('icacls.exe', [dir, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], cache, true)
  const pass = join(dir, 'keystore.pass')
  const key = join(dir, 'seans.p12')
  if (existsSync(pass) !== existsSync(key)) throw Error('Incomplete signing key. Restore the backup in ' + dir)
  if (!existsSync(key)) {
    writeFileSync(pass, randomBytes(32).toString('hex') + '\n', { flag: 'wx' })
    run(keytool, ['-genkeypair', '-alias', 'seans', '-keystore', key,
      '-storetype', 'PKCS12', '-storepass:file', pass, '-keypass:file', pass,
      '-dname', 'CN=Seans Android', '-keyalg', 'RSA', '-keysize', '3072',
      '-validity', '10000', '-sigalg', 'SHA256withRSA'])
  }
  return dir
}

const assets = resolve(process.env.SEANS_ASSETS_DIR || join(project, 'dist-app'))
if (!existsSync(join(assets, 'index.html'))) throw Error('Run npm run build:app first.')
const tools = await prepare()
const root = import.meta.dirname
const scratch = mkdtempSync(join(cache, 'build-'))
const output = resolve(process.env.SEANS_APK || join(project, '../Seans.apk'))
const runHere = (program, ...args) => run(program, args, scratch)
const sources = folder => readdirSync(folder, { recursive: true })
  .filter(name => name.endsWith('.java')).map(name => join(folder, name))

for (const name of ['res/drawable', 'generated', 'classes', 'dex', 'signer']) {
  mkdirSync(join(scratch, name), { recursive: true })
}
copyFileSync(join(project, 'public/icon-512.png'), join(scratch, 'res/drawable/icon.png'))
runHere(tools.jar, 'xf', tools.aapt, 'aapt2.exe')
const aapt = join(scratch, 'aapt2.exe')
runHere(aapt, 'compile', '--dir', 'res', '-o', 'resources.zip')
runHere(aapt, 'link', '-I', tools.platform, '--manifest', join(root, 'AndroidManifest.xml'),
  '--min-sdk-version', '29', '--target-sdk-version', '35', '--java', 'generated',
  '-o', 'unsigned.apk', 'resources.zip')
runHere(tools.javac, '--release', '11', '-encoding', 'UTF-8', '-proc:none', '-classpath', tools.platform,
  '-d', 'classes', ...sources(join(root, 'src')), ...sources(join(scratch, 'generated')))
runHere(tools.jar, 'cf', 'compiled.jar', '-C', 'classes', '.')
runHere(tools.java, '-cp', tools.d8, 'com.android.tools.r8.D8', '--release', '--min-api', '29',
  '--lib', tools.jdk, '--lib', tools.platform, '--output', 'dex', 'compiled.jar')
// jar normalizes separators in nested ZIP entries on Windows, unlike aapt2 -A.
cpSync(assets, join(scratch, 'assets'), {recursive:true})
runHere(tools.jar, 'uf', 'unsigned.apk', '-C', 'dex', 'classes.dex', 'assets')
runHere(tools.javac, '-encoding', 'UTF-8', '-proc:none', '-classpath', tools.apksig,
  '-d', 'signer', join(root, 'Sign.java'))
runHere(tools.java, '-cp', 'signer;' + tools.apksig, 'Sign', signingKey(tools.keytool),
  'unsigned.apk', 'signed.apk')
const apk = join(scratch, 'signed.apk')
const info = run(aapt, ['dump', 'badging', apk], scratch, true)
if (!info.includes("package: name='ru.seans.watch2'") || !info.includes('launchable-activity:')
    || !info.includes("minSdkVersion:'29'") || !info.includes("targetSdkVersion:'35'")) {
  throw Error('Unexpected package, SDK version or missing launcher activity.')
}
const entries = run(tools.jar, ['tf', apk], scratch, true).split(/\r?\n/)
if (!entries.includes('assets/index.html') || !entries.includes('assets/voice-capture.js') ||
    !entries.some(name => /^assets\/assets\/index-.*\.js$/.test(name))) {
  throw Error('The APK does not include the client or audio worklet.')
}
console.log(info.split(/\r?\n/).filter(s => /^(package|launchable-activity|minSdkVersion|targetSdkVersion):/.test(s)).join('\n'))
copyFileSync(apk, output)
console.log(output, 'SHA-256', await sha256(output))
