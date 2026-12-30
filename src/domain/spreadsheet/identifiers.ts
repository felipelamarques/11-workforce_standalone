import type { ProjectNameNormalization } from './types.ts'

export interface IdentifierOccurrence {
  readonly original: string
  readonly row: number
}

export interface IdentifierGroup {
  readonly comparisonKey: string
  readonly originalValues: readonly string[]
  readonly rows: readonly number[]
  readonly kind: 'exact-repeat' | 'normalization-collision'
}

export function normalizeIdentifierKey(original: string): string {
  const value = original.trim()
  if (!/^\d+$/.test(value)) return value
  return value.replace(/^0+(?=\d)/, '')
}

export function inspectIdentifierGroups(occurrences: readonly IdentifierOccurrence[]): IdentifierGroup[] {
  const groups = new Map<string, IdentifierOccurrence[]>()
  for (const occurrence of occurrences) {
    const key = normalizeIdentifierKey(occurrence.original)
    const values = groups.get(key) ?? []
    values.push(occurrence)
    groups.set(key, values)
  }
  return [...groups.entries()]
    .filter(([, values]) => values.length > 1)
    .map(([comparisonKey, values]) => {
      const originalValues = [...new Set(values.map((value) => value.original))]
      return {
        comparisonKey,
        originalValues,
        rows: values.map((value) => value.row),
        kind: originalValues.length > 1 ? 'normalization-collision' : 'exact-repeat',
      }
    })
}

export function normalizeProjectName(name: string, config: ProjectNameNormalization): string {
  let key = name.normalize('NFC').trim()
  if (config.collapseWhitespace) key = key.replace(/\s+/gu, ' ')
  if (!config.caseSensitive) key = key.toLowerCase()
  return key
}

export function extractProfitCenterCode(description: string): string | null {
  return /^\s*(\d+)/u.exec(description)?.[1] ?? null
}
