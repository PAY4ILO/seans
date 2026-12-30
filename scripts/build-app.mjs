import { build } from 'vite'
import { writeFileSync } from 'node:fs'
import { extensionZip } from '../server/download.ts'

process.env.VITE_DIRECT = '1'
process.env.PAGES_URL = 'https://pay4ilo.github.io/seans/'
await build({base: '/', build: {outDir: 'dist-app'}})
writeFileSync('dist-app/seans-extension.zip', extensionZip())
