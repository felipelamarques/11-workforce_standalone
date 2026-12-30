const TABLES: Int32Array[] = (() => {
  const tables: Int32Array[] = []
  const first = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    first[n] = c
  }
  tables.push(first)
  for (let t = 1; t < 4; t++) {
    const previous = tables[t - 1] as Int32Array
    const table = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      const value = previous[n] as number
      table[n] = (first[value & 0xff] as number) ^ (value >>> 8)
    }
    tables.push(table)
  }
  return tables
})()

// Incremental CRC-32 (IEEE) used to verify ZIP entries while they are streamed.
export class Crc32 {
  private state = -1

  update(chunk: Uint8Array): void {
    const [t0, t1, t2, t3] = TABLES as [Int32Array, Int32Array, Int32Array, Int32Array]
    let crc = this.state
    let i = 0
    const fast = chunk.length - 3
    for (; i < fast; i += 4) {
      crc ^= (chunk[i] as number) | ((chunk[i + 1] as number) << 8) | ((chunk[i + 2] as number) << 16) | ((chunk[i + 3] as number) << 24)
      crc =
        (t3[crc & 0xff] as number) ^
        (t2[(crc >>> 8) & 0xff] as number) ^
        (t1[(crc >>> 16) & 0xff] as number) ^
        (t0[crc >>> 24] as number)
    }
    for (; i < chunk.length; i++) crc = (t0[(crc ^ (chunk[i] as number)) & 0xff] as number) ^ (crc >>> 8)
    this.state = crc
  }

  digest(): number {
    return (this.state ^ -1) >>> 0
  }
}
