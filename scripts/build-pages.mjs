import { build } from 'vite'
import { copyFileSync, writeFileSync } from 'node:fs'
import { extensionZip } from '../server/download.ts'
process.env.VITE_DIRECT = '1'
process.env.PAGES_URL = 'https://pay4ilo.github.io/seans/'
await build({base: '/seans/'})
copyFileSync('dist/index.html', 'dist/404.html')
writeFileSync('dist/seans-extension.zip', extensionZip())
