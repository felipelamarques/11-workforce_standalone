import type { CellValue, ColumnType, DateSystem, IssueCode } from './types.ts'
import type { NumericTextConfig } from './types.ts'

export type Normalized =
  | { readonly kind: 'value'; readonly value: string | number }
  | { readonly kind: 'blank' }
  | { readonly kind: 'invalid'; readonly code: IssueCode }

export interface NormalizeContext {
  readonly dateSystem: DateSystem
  readonly maxCellChars: number
  readonly strictNumericText?: boolean
  readonly numericText?: NumericTextConfig
}

const MS_PER_DAY = 86_400_000
const BLANK: Normalized = { kind: 'blank' }

const invalid = (code: IssueCode): Normalized => ({ kind: 'invalid', code })
const value = (v: string | number): Normalized => ({ kind: 'value', value: v })

// Converts an Excel serial to days since 1970-01-01, or null when not a real date.
export function excelSerialToEpochDay(serial: number, system: DateSystem): number | null {
  if (!Number.isFinite(serial)) return null
  const whole = Math.floor(serial)
  if (system === '1904') {
    return whole >= 0 && whole <= 2_957_003 ? whole - 24_107 : null
  }
  // Excel's 1900 system treats 1900 as a leap year: serial 60 does not exist.
  if (whole < 1 || whole === 60 || whole > 2_958_465) return null
  return whole < 60 ? whole - 25_568 : whole - 25_569
}

export function epochDayToIso(epochDay: number): string {
  return new Date(epochDay * MS_PER_DAY).toISOString().slice(0, 10)
}

export function epochDayToMonth(epochDay: number): string {
  return epochDayToIso(epochDay).slice(0, 7)
}

export function isoToEpochDay(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (match === null) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const ms = Date.UTC(year, month - 1, day)
  const check = new Date(ms)
  const valid = check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
  return valid ? ms / MS_PER_DAY : null
}

const DECIMAL_TEXT = /^[+-]?\d+(?:[.,]\d+)?$/
const STRICT_DECIMAL_TEXT = /^[+-]?\d+(?:\.\d+)?$/
const PERCENT_TEXT = /^([+-]?\d+(?:[.,]\d+)?)\s*%$/

function parseDecimal(text: string, config?: NumericTextConfig): number | null {
  if (config === undefined) return Number(text.replace(',', '.'))
  const sign = /^[+-]/.test(text) ? text[0] : ''
  const unsigned = sign === '' ? text : text.slice(1)
  const decimalParts = unsigned.split(config.decimalSeparator)
  if (decimalParts.length > 2) return null
  const whole = decimalParts[0] ?? ''
  const fraction = decimalParts[1]
  if (fraction !== undefined && !/^\d+$/.test(fraction)) return null

  let wholeDigits = whole
  if (config.groupSeparator !== undefined && whole.includes(config.groupSeparator)) {
    const groups = whole.split(config.groupSeparator)
    const [first, ...rest] = groups
    if (
      first === undefined ||
      !/^\d{1,3}$/.test(first) ||
      rest.some((group) => !/^\d{3}$/.test(group))
    ) {
      return null
    }
    wholeDigits = groups.join('')
  } else if (!/^\d+$/.test(whole)) return null

  return Number(`${sign}${wholeDigits}${fraction === undefined ? '' : `.${fraction}`}`)
}

function normalizeDate(cell: CellValue, ctx: NormalizeContext): Normalized {
  if (typeof cell === 'number') {
    const day = excelSerialToEpochDay(cell, ctx.dateSystem)
    return day === null ? invalid('INVALID_DATE') : value(day)
  }
  if (typeof cell === 'string') {
    const day = isoToEpochDay(cell.trim())
    return day === null ? invalid('INVALID_DATE') : value(day)
  }
  return invalid('INVALID_DATE')
}

function normalizeId(cell: CellValue): Normalized {
  if (typeof cell === 'string') return value(cell.trim())
  if (typeof cell === 'number' && Number.isSafeInteger(cell)) return value(String(cell))
  return invalid('INVALID_ID')
}

function normalizeText(cell: CellValue): Normalized {
  if (typeof cell === 'string') return value(cell.trim())
  if (typeof cell === 'number' && Number.isFinite(cell)) return value(String(cell))
  return invalid('INVALID_TEXT')
}

function normalizeNumber(cell: CellValue, ctx: NormalizeContext): Normalized {
  if (typeof cell === 'number') return Number.isFinite(cell) ? value(cell) : invalid('INVALID_NUMBER')
  if (typeof cell === 'string') {
    const text = cell.trim()
    if (ctx.numericText !== undefined) {
      const parsed = parseDecimal(text, ctx.numericText)
      return parsed !== null && Number.isFinite(parsed) ? value(parsed) : invalid('INVALID_NUMBER')
    }
    const valid = ctx.strictNumericText === true ? STRICT_DECIMAL_TEXT.test(text) : DECIMAL_TEXT.test(text)
    if (!valid) return invalid('INVALID_NUMBER')
    const parsed = parseDecimal(text)
    return parsed !== null && Number.isFinite(parsed) ? value(parsed) : invalid('INVALID_NUMBER')
  }
  return invalid('INVALID_NUMBER')
}

// Ratios are decimal fractions; text such as "12,5%" is converted to 0.125.
function normalizeRatio(cell: CellValue, ctx: NormalizeContext): Normalized {
  if (typeof cell === 'string') {
    const percent = PERCENT_TEXT.exec(cell.trim())
    if (percent?.[1] !== undefined) {
      if (ctx.strictNumericText === true && ctx.numericText === undefined && percent[1].includes(',')) {
        return invalid('INVALID_NUMBER')
      }
      const parsed = parseDecimal(percent[1], ctx.numericText)
      if (parsed !== null && Number.isFinite(parsed)) return value(parsed / 100)
      return invalid('INVALID_NUMBER')
    }
  }
  return normalizeNumber(cell, ctx)
}

// Zeros and negative numbers are valid values; only blank cells are "missing".
export function normalizeCell(cell: CellValue, type: ColumnType, ctx: NormalizeContext): Normalized {
  if (cell === null) return BLANK
  if (typeof cell === 'object') return invalid('CELL_ERROR')
  if (typeof cell === 'string') {
    if (cell.length > ctx.maxCellChars) return invalid('CELL_TOO_LONG')
    if (cell.trim() === '') return BLANK
  }

  switch (type) {
    case 'date':
      return normalizeDate(cell, ctx)
    case 'id':
      return normalizeId(cell)
    case 'text':
      return normalizeText(cell)
    case 'number':
      return normalizeNumber(cell, ctx)
    case 'ratio':
      return normalizeRatio(cell, ctx)
  }
}
