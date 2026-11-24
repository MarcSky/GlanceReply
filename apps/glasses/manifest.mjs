import { readFileSync, writeFileSync } from 'node:fs'

if (!process.env.VITE_API_URL) throw new Error('Set VITE_API_URL to the backend address before packing.')
const manifest = JSON.parse(readFileSync('app.json', 'utf8'))
manifest.permissions[0].whitelist = [new URL(process.env.VITE_API_URL).origin]
writeFileSync('app.local.json', `${JSON.stringify(manifest, null, 2)}\n`)
