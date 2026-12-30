import type { ReadonlyRecordStore } from './recordStore.ts'

// Deterministic, order-sensitive digest of the normalized columns (cyrb53, 53 bits). It exists to
// compare the output of different readers; it is not a cryptographic hash.
export function storeChecksum(store: ReadonlyRecordStore, fields: readonly string[]): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  const mix = (text: string): void => {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      h1 = Math.imul(h1 ^ code, 2654435761)
      h2 = Math.imul(h2 ^ code, 1597334677)
    }
  }
  for (const field of fields) {
    const column = store.columnIndex(field)
    if (column < 0) continue
    mix(`#${field}:`)
    for (let row = 0; row < store.length; row++) mix(`${String(store.valueAt(column, row))}|`)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}
