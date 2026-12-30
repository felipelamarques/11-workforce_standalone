import type { ReadonlyRecordStore } from '../import/recordStore.ts'
import type { RegistrySnapshot } from '../sources/SourceRegistry.ts'
import { epochDayToMonth, isoToEpochDay } from '../../domain/spreadsheet/normalizers.ts'
import { SOURCE_ROLES } from '../../domain/sources/sourceRole.ts'

export const TEMPORAL_ROLES = ['overview', 'allocation', 'availability'] as const
export type TemporalRole = typeof TEMPORAL_ROLES[number]
export interface Coverage { readonly rows: number; readonly first: number; readonly last: number }
export interface TemporalCoverage { readonly months: ReadonlyMap<string, Coverage>; readonly unresolvedRows: number }

export function scanCoverage(store: ReadonlyRecordStore | undefined, role: TemporalRole): TemporalCoverage {
  const months = new Map<string, Coverage>()
  let unresolvedRows = 0
  if (!store) return { months, unresolvedRows }
  const add = (first: number, last: number) => {
    const month = epochDayToMonth(first)
    const previous = months.get(month)
    months.set(month, { rows: (previous?.rows ?? 0) + 1,
      first: Math.min(first, previous?.first ?? first), last: Math.max(last, previous?.last ?? last) })
  }
  if (role === 'overview') {
    const start = store.columnIndex('startDate'), end = store.columnIndex('endDate')
    for (let row = 0; row < store.length; row++) {
      const first = store.valueAt(start, row), last = store.valueAt(end, row)
      // Monthly totals cannot be apportioned across months without a business rule.
      if (typeof first !== 'number' || typeof last !== 'number' || first > last ||
          epochDayToMonth(first) !== epochDayToMonth(last)) unresolvedRows++
      else add(first, last)
    }
  } else {
    let count = 0
    store.forEachDate('date', (day) => { add(day, day); count++ })
    unresolvedRows = store.length - count
  }
  return { months, unresolvedRows }
}

export function commonMonths(coverage: Readonly<Record<TemporalRole, TemporalCoverage>>): string[] {
  return [...coverage.overview.months.keys()].filter((month) =>
    TEMPORAL_ROLES.every((role) => coverage[role].months.has(month))).sort()
}

// Observed date bounds, not a guarantee that every day or employee is represented.
export function partialCoverage(month: string, coverage: Coverage): boolean {
  const first = isoToEpochDay(month + '-01')
  if (first === null) return true
  const date = new Date(first * 86_400_000)
  date.setUTCMonth(date.getUTCMonth() + 1)
  return coverage.first > first || coverage.last < date.getTime() / 86_400_000 - 1
}

export function competenceRevision(snapshot: RegistrySnapshot): string {
  return JSON.stringify([snapshot.generation, ...SOURCE_ROLES.map((role) => snapshot.sources[role].committed?.revision ?? null)])
}
