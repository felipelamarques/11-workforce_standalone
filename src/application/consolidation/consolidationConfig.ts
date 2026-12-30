import { normalizeProjectName } from '../../domain/spreadsheet/identifiers.ts'

export const IC_FIELDS = ['internal1', 'internal2', 'internal3', 'internal4', 'internal5', 'internal6', 'internal7'] as const
export type InternalField = typeof IC_FIELDS[number]

export interface ConsolidationConfig {
  readonly internalCategories: readonly { readonly label: string; readonly aliases: readonly string[] }[]
}

export const CATEGORY_NORMALIZATION = { caseSensitive: false, collapseWhitespace: true }
export const categoryKey = (name: string): string => normalizeProjectName(name, CATEGORY_NORMALIZATION)

export const DEFAULT_CONSOLIDATION_CONFIG: ConsolidationConfig = {
  internalCategories: IC_FIELDS.map((_, i) => ({ label: 'IC ' + (i + 1), aliases: ['IC ' + (i + 1)] })),
}

// Category labels and accepted values come from the local build only.
export function parseConsolidationConfig(input: unknown): ConsolidationConfig {
  if (!input || typeof input !== 'object' || !('internalCategories' in input) ||
      !Array.isArray(input.internalCategories) || input.internalCategories.length !== IC_FIELDS.length) {
    throw new Error('Consolidation configuration must define seven internal categories.')
  }
  const seen = new Set<string>()
  const labels = new Set<string>()
  const internalCategories = input.internalCategories.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('label' in entry) || typeof entry.label !== 'string' ||
        !categoryKey(entry.label) || entry.label.length > 128 ||
        !('aliases' in entry) || !Array.isArray(entry.aliases) || !entry.aliases.length || entry.aliases.length > 32) {
      throw new Error('Invalid internal category configuration.')
    }
    const label = entry.label.trim()
    if (labels.has(categoryKey(label))) throw new Error('Duplicate internal category label.')
    labels.add(categoryKey(label))
    const aliases = entry.aliases.map((alias: unknown) => {
      if (typeof alias !== 'string' || !categoryKey(alias) || alias.length > 128) throw new Error('Invalid internal category alias.')
      return alias.trim()
    })
    for (const key of new Set([label, ...aliases].map(categoryKey))) {
      if (seen.has(key)) throw new Error('Conflicting internal category aliases.')
      seen.add(key)
    }
    return { label, aliases }
  })
  return { internalCategories }
}

export function categoryIndex(config: ConsolidationConfig): ReadonlyMap<string, InternalField> {
  const result = new Map<string, InternalField>()
  parseConsolidationConfig(config).internalCategories.forEach((category, index) => {
    for (const alias of [category.label, ...category.aliases]) result.set(categoryKey(alias), IC_FIELDS[index]!)
  })
  return result
}
