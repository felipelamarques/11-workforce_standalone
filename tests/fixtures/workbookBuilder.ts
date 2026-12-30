import * as XLSX from 'xlsx'

export type FixtureCell = string | number | boolean | null

export interface FixtureSheet {
  readonly name: string
  readonly rows: readonly (readonly FixtureCell[])[]
}

export interface BuildOptions {
  readonly bookType?: 'xlsx' | 'biff8'
  readonly date1904?: boolean
}

// Builds small synthetic workbooks entirely in memory. Date cells are written as
// plain serial numbers so every reader configuration sees identical inputs.
export function buildWorkbook(sheets: readonly FixtureSheet[], options: BuildOptions = {}): Uint8Array {
  const book = XLSX.utils.book_new()
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheet.rows.map((row) => [...row])), sheet.name)
  }
  if (options.date1904 === true) book.Workbook = { ...book.Workbook, WBProps: { date1904: true } }
  const out = XLSX.write(book, { type: 'array', bookType: options.bookType ?? 'xlsx' }) as ArrayBuffer | number[]
  return out instanceof ArrayBuffer ? new Uint8Array(out) : Uint8Array.from(out)
}

export function toInput(name: string, bytes: Uint8Array): { name: string; size: number; read: () => Promise<ArrayBuffer> } {
  const copy = bytes.slice().buffer
  return { name, size: bytes.byteLength, read: () => Promise.resolve(copy.slice(0)) }
}

// 2024-03-01 as Excel 1900 serial.
export const SERIAL_2024_03_01 = 45352
