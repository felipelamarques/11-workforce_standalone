import { normalizeHeader } from './headers.ts'
import type { ColumnSpec, ColumnType, SourceProfile } from './types.ts'

const TYPES: readonly ColumnType[] = ['date', 'id', 'text', 'number', 'ratio']
const MAX_COLUMNS = 64
const MAX_ALIASES = 32
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/

export type ProfileConfigResult =
  | { readonly ok: true; readonly profile: SourceProfile }
  | { readonly ok: false; readonly errors: readonly string[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Validates a user-supplied profile (kept in memory only). Error messages never
// echo the supplied values, so they cannot leak configuration or workbook text.
export function parseProfileConfig(input: unknown): ProfileConfigResult {
  const errors: string[] = []
  if (!isRecord(input)) return { ok: false, errors: ['Profile must be an object.'] }
  const columnsInput = input['columns']
  if (!Array.isArray(columnsInput) || columnsInput.length === 0 || columnsInput.length > MAX_COLUMNS) {
    return { ok: false, errors: [`"columns" must be an array with 1 to ${MAX_COLUMNS} entries.`] }
  }

  const columns: ColumnSpec[] = []
  const fields = new Set<string>()
  columnsInput.forEach((raw: unknown, index) => {
    const label = `columns[${index}]`
    if (!isRecord(raw)) {
      errors.push(`${label} must be an object.`)
      return
    }
    const { field, aliases, type, required } = raw
    if (typeof field !== 'string' || !FIELD_NAME.test(field)) errors.push(`${label}.field is invalid.`)
    else if (fields.has(field)) errors.push(`${label}.field is duplicated.`)
    else fields.add(field)
    if (!TYPES.includes(type as ColumnType)) errors.push(`${label}.type is invalid.`)
    if (typeof required !== 'boolean') errors.push(`${label}.required must be a boolean.`)
    if (!Array.isArray(aliases) || aliases.length === 0 || aliases.length > MAX_ALIASES || !aliases.every((a) => typeof a === 'string')) {
      errors.push(`${label}.aliases must be 1 to ${MAX_ALIASES} strings.`)
      return
    }
    const normalized = (aliases as string[]).map((alias) => normalizeHeader(alias)).filter((alias) => alias !== '')
    if (normalized.length === 0) errors.push(`${label}.aliases has no usable value.`)
    if (errors.length === 0) {
      columns.push({ field: field as string, aliases: normalized, type: type as ColumnType, required: required as boolean })
    }
  })

  if (errors.length === 0 && !columns.some((column) => column.required)) errors.push('At least one column must be required.')
  return errors.length > 0 ? { ok: false, errors } : { ok: true, profile: { id: 'custom', columns } }
}
