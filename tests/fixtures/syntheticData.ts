export type Rng = () => number

// Deterministic PRNG (mulberry32) so benchmarks and tests are reproducible.
export function createRng(seed: number): Rng {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

export type SyntheticKind = 'availability' | 'allocation'

export interface SyntheticSpec {
  readonly kind: SyntheticKind
  readonly rows: number
  readonly columns: number
  readonly seed: number
  readonly employees: number
  readonly projects: number
  // First day of the synthetic competence as Excel 1900 serial (default 2024-03-01).
  readonly startSerial: number
  readonly days: number
}

export const STRING_POOL_PREFIXES = { employee: 'E', project: 'Synthetic Project ' } as const

export function headerRow(spec: SyntheticSpec): string[] {
  const base =
    spec.kind === 'availability'
      ? ['Date', 'Employee ID', 'Available Hours']
      : ['Date', 'Employee ID', 'Scheduled Hours', 'Project Name', 'Project Type']
  const header = [...base]
  for (let i = base.length; i < spec.columns; i++) header.push(`Extra ${i - base.length + 1}`)
  return header
}

export const employeeId = (index: number): string => `${STRING_POOL_PREFIXES.employee}${String(index).padStart(6, '0')}`
export const projectName = (index: number): string => `${STRING_POOL_PREFIXES.project}${index}`
export const projectType = (index: number): string => `Type ${index % 5}`
export const fillerWord = (index: number): string => `Note ${index % 50}`

export interface SyntheticRow {
  readonly serial: number
  readonly employee: number
  readonly hours: number
  readonly project: number
}

// Row values are fully determined by (seed, rowIndex) so expected totals are computable.
export function syntheticRow(spec: SyntheticSpec, rowIndex: number): SyntheticRow {
  const rng = createRng(spec.seed ^ Math.imul(rowIndex + 1, 0x9e3779b1))
  return {
    serial: spec.startSerial + Math.floor(rng() * spec.days),
    employee: Math.floor(rng() * spec.employees),
    hours: Math.round(rng() * 16 * 4) / 4,
    project: Math.floor(rng() * spec.projects),
  }
}

export function syntheticCells(spec: SyntheticSpec, rowIndex: number): (string | number)[] {
  const row = syntheticRow(spec, rowIndex)
  const cells: (string | number)[] = [row.serial, employeeId(row.employee), row.hours]
  if (spec.kind === 'allocation') cells.push(projectName(row.project), projectType(row.project))
  for (let i = cells.length; i < spec.columns; i++) {
    cells.push(i % 3 === 0 ? fillerWord(rowIndex + i) : Math.round((row.hours * (i + 1)) % 97))
  }
  return cells
}

export function expectedTotals(spec: SyntheticSpec): { rows: number; hours: number } {
  let hours = 0
  for (let i = 0; i < spec.rows; i++) hours += syntheticRow(spec, i).hours
  return { rows: spec.rows, hours }
}
