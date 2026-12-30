export type MonthHistogram = ReadonlyMap<string, number>

export interface CompetenceCandidate {
  readonly competence: string
  readonly records: number
  readonly share: number
}

// Candidate months ordered by record count; the user confirms the final choice.
export function competenceCandidates(histogram: MonthHistogram): CompetenceCandidate[] {
  let total = 0
  for (const count of histogram.values()) total += count
  return [...histogram.entries()]
    .map(([competence, records]) => ({ competence, records, share: total === 0 ? 0 : records / total }))
    .sort((a, b) => b.records - a.records || a.competence.localeCompare(b.competence))
}

// Months present in every source; empty means there is no shared competence.
export function intersectCompetences(sources: readonly (readonly string[])[]): string[] {
  const [first, ...rest] = sources
  if (first === undefined) return []
  return first.filter((month) => rest.every((other) => other.includes(month))).sort()
}
