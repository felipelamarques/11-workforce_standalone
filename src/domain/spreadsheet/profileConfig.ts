import { normalizeHeader } from './headers.ts'
import type { ColumnSpec, ColumnType, NumericTextConfig, SourceProfile, TableContract, WorkbookContract } from './types.ts'

const TYPES: readonly ColumnType[] = ['date', 'id', 'text', 'number', 'ratio']
const MAX_COLUMNS = 64
const MAX_ALIASES = 32
const MAX_TABLES = 32
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/
const ID_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

export type ProfileConfigResult =
  | { readonly ok: true; readonly profile: SourceProfile }
  | { readonly ok: false; readonly errors: readonly string[] }

export type WorkbookContractConfigResult =
  | { readonly ok: true; readonly contract: WorkbookContract }
  | { readonly ok: false; readonly errors: readonly string[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseColumns(input: unknown, label: string, errors: string[]): ColumnSpec[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_COLUMNS) {
    errors.push(`${label} must be an array with 1 to ${MAX_COLUMNS} entries.`)
    return []
  }

  const columns: ColumnSpec[] = []
  const fields = new Set<string>()
  input.forEach((raw: unknown, index) => {
    const columnLabel = `${label}[${index}]`
    if (!isRecord(raw)) {
      errors.push(`${columnLabel} must be an object.`)
      return
    }
    const {
      field,
      aliases,
      type,
      required,
      nullable,
      businessRelevant,
      missingValueSeverity,
      retainRecordWhenMissing,
      allowedValues,
      numericText,
    } = raw
    let valid = true
    if (typeof field !== 'string' || !FIELD_NAME.test(field)) {
      errors.push(`${columnLabel}.field is invalid.`)
      valid = false
    } else if (fields.has(field)) {
      errors.push(`${columnLabel}.field is duplicated.`)
      valid = false
    } else fields.add(field)
    if (!TYPES.includes(type as ColumnType)) {
      errors.push(`${columnLabel}.type is invalid.`)
      valid = false
    }
    if (typeof required !== 'boolean') {
      errors.push(`${columnLabel}.required must be a boolean.`)
      valid = false
    }
    if (nullable !== undefined && typeof nullable !== 'boolean') {
      errors.push(`${columnLabel}.nullable must be a boolean.`)
      valid = false
    }
    if (businessRelevant !== undefined && typeof businessRelevant !== 'boolean') {
      errors.push(`${columnLabel}.businessRelevant must be a boolean.`)
      valid = false
    }
    if (
      missingValueSeverity !== undefined &&
      missingValueSeverity !== 'warning' &&
      missingValueSeverity !== 'row-error'
    ) {
      errors.push(`${columnLabel}.missingValueSeverity is invalid.`)
      valid = false
    }
    if (missingValueSeverity !== undefined && businessRelevant !== true) {
      errors.push(`${columnLabel}.missingValueSeverity requires businessRelevant to be true.`)
      valid = false
    }
    if (retainRecordWhenMissing !== undefined && typeof retainRecordWhenMissing !== 'boolean') {
      errors.push(`${columnLabel}.retainRecordWhenMissing must be a boolean.`)
      valid = false
    }
    if (
      !Array.isArray(aliases) ||
      aliases.length === 0 ||
      aliases.length > MAX_ALIASES ||
      !aliases.every((alias) => typeof alias === 'string')
    ) {
      errors.push(`${columnLabel}.aliases must be 1 to ${MAX_ALIASES} strings.`)
      valid = false
    }
    if (
      allowedValues !== undefined &&
      (!Array.isArray(allowedValues) || allowedValues.length === 0 || !allowedValues.every((item) => typeof item === 'string'))
    ) {
      errors.push(`${columnLabel}.allowedValues must be a non-empty array of strings.`)
      valid = false
    }
    let parsedNumericText: NumericTextConfig | undefined
    if (numericText !== undefined) {
      if (
        !isRecord(numericText) ||
        (numericText['decimalSeparator'] !== '.' && numericText['decimalSeparator'] !== ',') ||
        (numericText['groupSeparator'] !== undefined &&
          ![',', '.', ' ', '\u00a0', '\u202f'].includes(numericText['groupSeparator'] as string)) ||
        numericText['decimalSeparator'] === numericText['groupSeparator']
      ) {
        errors.push(`${columnLabel}.numericText is invalid.`)
        valid = false
      } else {
        parsedNumericText = {
          decimalSeparator: numericText['decimalSeparator'],
          ...(numericText['groupSeparator'] === undefined ? {} : { groupSeparator: numericText['groupSeparator'] as NumericTextConfig['groupSeparator'] }),
        }
      }
    }
    if (!valid) return

    const normalizedAliases = (aliases as string[]).map(normalizeHeader).filter((alias) => alias !== '')
    if (normalizedAliases.length === 0) {
      errors.push(`${columnLabel}.aliases has no usable value.`)
      return
    }
    const spec: ColumnSpec = {
      field: field as string,
      aliases: normalizedAliases,
      type: type as ColumnType,
      required: required as boolean,
      ...(nullable === undefined ? {} : { nullable: nullable as boolean }),
      ...(businessRelevant === undefined ? {} : { businessRelevant: businessRelevant as boolean }),
      ...(missingValueSeverity === undefined ? {} : { missingValueSeverity: missingValueSeverity as ColumnSpec['missingValueSeverity'] }),
      ...(retainRecordWhenMissing === undefined ? {} : { retainRecordWhenMissing: retainRecordWhenMissing as boolean }),
      ...(allowedValues === undefined ? {} : { allowedValues: [...(allowedValues as string[])] }),
      ...(parsedNumericText === undefined ? {} : { numericText: parsedNumericText }),
    }
    columns.push(spec)
  })
  return columns
}

function normalizeNameList(input: unknown, label: string, errors: string[]): string[] | undefined {
  if (input === undefined) return undefined
  if (
    !Array.isArray(input) ||
    input.length === 0 ||
    input.length > MAX_ALIASES ||
    !input.every((item) => typeof item === 'string')
  ) {
    errors.push(`${label} must be 1 to ${MAX_ALIASES} strings.`)
    return undefined
  }
  const names = (input as string[]).map(normalizeHeader).filter((name) => name !== '')
  if (names.length === 0) errors.push(`${label} has no usable value.`)
  return names
}

// Validates a user-supplied profile (kept in memory only). Error messages never
// echo the supplied values, so they cannot leak configuration or workbook text.
export function parseProfileConfig(input: unknown): ProfileConfigResult {
  const errors: string[] = []
  if (!isRecord(input)) return { ok: false, errors: ['Profile must be an object.'] }
  const columns = parseColumns(input['columns'], '"columns"', errors)

  if (errors.length === 0 && !columns.some((column) => column.required)) errors.push('At least one column must be required.')
  return errors.length > 0 ? { ok: false, errors } : { ok: true, profile: { id: 'custom', columns } }
}

export function parseWorkbookContractConfig(input: unknown): WorkbookContractConfigResult {
  const errors: string[] = []
  if (!isRecord(input)) return { ok: false, errors: ['Workbook contract must be an object.'] }
  const { id, version, tables } = input
  if (typeof id !== 'string' || !ID_NAME.test(id)) errors.push('Workbook contract id is invalid.')
  if (typeof version !== 'string' || version.trim() === '' || version.length > 32) errors.push('Workbook contract version is invalid.')
  if (!Array.isArray(tables) || tables.length === 0 || tables.length > MAX_TABLES) {
    errors.push(`"tables" must be an array with 1 to ${MAX_TABLES} entries.`)
    return { ok: false, errors }
  }

  const parsedTables: TableContract[] = []
  const tableIds = new Set<string>()
  tables.forEach((raw: unknown, index) => {
    const label = `tables[${index}]`
    if (!isRecord(raw)) {
      errors.push(`${label} must be an object.`)
      return
    }
    const { id: tableId, required, worksheetAliases, columns, projectNameNormalization } = raw
    let valid = true
    if (typeof tableId !== 'string' || !ID_NAME.test(tableId)) {
      errors.push(`${label}.id is invalid.`)
      valid = false
    } else if (tableIds.has(tableId)) {
      errors.push(`${label}.id is duplicated.`)
      valid = false
    } else tableIds.add(tableId)
    if (typeof required !== 'boolean') {
      errors.push(`${label}.required must be a boolean.`)
      valid = false
    }
    const aliases = normalizeNameList(worksheetAliases, `${label}.worksheetAliases`, errors)
    const parsedColumns = parseColumns(columns, `${label}.columns`, errors)
    if (!parsedColumns.some((column) => column.required)) {
      errors.push(`${label} must contain at least one required column.`)
      valid = false
    }
    let projectNormalization: TableContract['projectNameNormalization']
    if (projectNameNormalization !== undefined) {
      if (
        !isRecord(projectNameNormalization) ||
        typeof projectNameNormalization['caseSensitive'] !== 'boolean' ||
        typeof projectNameNormalization['collapseWhitespace'] !== 'boolean'
      ) {
        errors.push(`${label}.projectNameNormalization is invalid.`)
        valid = false
      } else {
        projectNormalization = {
          caseSensitive: projectNameNormalization['caseSensitive'],
          collapseWhitespace: projectNameNormalization['collapseWhitespace'],
        }
      }
    }
    if (!valid) return
    parsedTables.push({
      id: tableId as string,
      required: required as boolean,
      columns: parsedColumns,
      ...(aliases === undefined ? {} : { worksheetAliases: aliases }),
      ...(projectNormalization === undefined ? {} : { projectNameNormalization: projectNormalization }),
    })
  })

  if (errors.length === 0 && !parsedTables.some((table) => table.required)) {
    errors.push('At least one table must be required.')
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    contract: { id: id as string, version: (version as string).trim(), tables: parsedTables },
  }
}
