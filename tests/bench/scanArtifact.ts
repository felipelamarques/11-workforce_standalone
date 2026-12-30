// Scans built single-file HTML artifacts for network-capable constructs and external references.
import { readFile } from 'node:fs/promises'

const PATTERNS = {
  fetch: /\bfetch\s*\(/,
  xhr: /XMLHttpRequest/,
  websocket: /\bWebSocket\b/,
  sendBeacon: /sendBeacon/,
  eventSource: /\bEventSource\b/,
  importScripts: /importScripts\s*\(/,
  linkTag: /<link\b/i,
  externalSrc: /\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i,
  dynamicImport: /\bimport\s*\(/,
}

let failed = false
for (const file of process.argv.slice(2)) {
  const text = await readFile(file, 'utf8')
  const hits = Object.entries(PATTERNS).filter(([, re]) => re.test(text)).map(([name]) => name)
  console.log(`${file}: ${text.length} chars; ${hits.length === 0 ? 'no matches' : `MATCHES ${hits.join(', ')}`}`)
  if (hits.length > 0) failed = true
}
process.exitCode = failed ? 1 : 0
