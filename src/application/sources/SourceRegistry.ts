import { SOURCE_ROLES, type SourceRole } from '../../domain/sources/sourceRole.ts'
import type { ImportIssue } from '../../domain/spreadsheet/types.ts'
import type { IssueSummary } from '../import/analyzeSource.ts'
import type { ReadonlyRecordStore } from '../import/recordStore.ts'
import type { RetainedWorkbookSummary } from '../import/workbookSummary.ts'
import type { SourceImportResult } from './SourceImportPort.ts'

export interface AttemptFile {
  readonly fileName: string
  readonly fileBytes: number
  readonly startedAt: number
}

export type SourceAttempt =
  | { readonly kind: 'idle' }
  | (AttemptFile & { readonly kind: 'running'; readonly operationId: number })
  | (AttemptFile & { readonly kind: 'cancelled'; readonly finishedAt: number })
  | (AttemptFile & {
    readonly kind: 'failed'; readonly finishedAt: number
    readonly issues: readonly ImportIssue[]; readonly diagnostics: readonly IssueSummary[]
  })

export interface CommittedSource {
  readonly revision: number
  readonly fileName: string
  readonly fileBytes: number
  readonly committedAt: number
  readonly contractId: string
  readonly contractVersion: string
  readonly summary: RetainedWorkbookSummary
  readonly storeBytes: number
  // Deterministic metadata composition, not a cryptographic digest.
  readonly outputChecksum: string
}

export type SourceStatus = 'empty' | 'importing' | 'ready' | 'replacing' | 'failed' | 'cancelled'

export interface SourceSnapshot {
  readonly role: SourceRole
  readonly revision: number
  readonly committed: CommittedSource | null
  readonly attempt: SourceAttempt
  readonly status: SourceStatus
}

export interface RegistrySnapshot {
  readonly generation: number
  readonly sources: Readonly<Record<SourceRole, SourceSnapshot>>
  readonly activeRole: SourceRole | null
  readonly readyCount: number
  readonly totalStoreBytes: number
}

const idle: SourceAttempt = Object.freeze({ kind: 'idle' })

function statusOf(committed: CommittedSource | null, attempt: SourceAttempt): SourceStatus {
  if (attempt.kind === 'running') return committed ? 'replacing' : 'importing'
  if (committed) return 'ready'
  return attempt.kind === 'idle' ? 'empty' : attempt.kind
}

// Metadata is plain structured-clone data. Freeze it recursively once, never the stores.
function freezeMetadata<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeMetadata(child)
    Object.freeze(value)
  }
  return value
}

function makeSource(role: SourceRole, revision = 0, committed: CommittedSource | null = null, attempt: SourceAttempt = idle): SourceSnapshot {
  return Object.freeze({ role, revision, committed, attempt, status: statusOf(committed, attempt) })
}

function makeSnapshot(generation: number, sources: Record<SourceRole, SourceSnapshot>): RegistrySnapshot {
  let activeRole: SourceRole | null = null
  let readyCount = 0
  let totalStoreBytes = 0
  for (const role of SOURCE_ROLES) {
    const source = sources[role]
    if (source.attempt.kind === 'running') activeRole = role
    if (source.committed) {
      readyCount += 1
      totalStoreBytes += source.committed.storeBytes
    }
  }
  return Object.freeze({ generation, sources: Object.freeze(sources), activeRole, readyCount, totalStoreBytes })
}

function emptySources(): Record<SourceRole, SourceSnapshot> {
  return {
    overview: makeSource('overview'), allocation: makeSource('allocation'),
    availability: makeSource('availability'), mapping: makeSource('mapping'),
  }
}

export function workbookOutputChecksum(summary: RetainedWorkbookSummary, contractId: string, version: string): string {
  // JSON encoding makes table ID/checksum boundaries unambiguous. Sort by ID, not locale.
  const tables = summary.tables.map((table) => [table.tableId, table.outputChecksum] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return JSON.stringify([contractId, version, tables])
}

// The registry owns committed stores; only metadata is exposed to subscribers.
// Snapshots are referentially stable until a transition, suitable for useSyncExternalStore.
export class SourceRegistry {
  private snapshot = makeSnapshot(0, emptySources())
  private readonly data = new Map<SourceRole, ReadonlyMap<string, ReadonlyRecordStore>>()
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): RegistrySnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getStore(role: SourceRole, tableId: string): ReadonlyRecordStore | undefined {
    return this.data.get(role)?.get(tableId)
  }

  begin(role: SourceRole, attempt: Extract<SourceAttempt, { kind: 'running' }>): void {
    if (this.snapshot.activeRole !== null) throw new Error('Registry already has an active operation.')
    const source = this.snapshot.sources[role]
    this.replace(role, makeSource(role, source.revision, source.committed, freezeMetadata({ ...attempt })))
  }

  commit(role: SourceRole, operationId: number, result: Extract<SourceImportResult, { ok: true }>, committedAt: number): void {
    const source = this.snapshot.sources[role]
    const attempt = this.running(role, operationId)
    const stores = new Map(result.stores)
    const summary = freezeMetadata(structuredClone(result.summary))
    const revision = source.revision + 1
    const committed = Object.freeze({
      revision,
      fileName: attempt.fileName,
      fileBytes: attempt.fileBytes,
      committedAt,
      contractId: result.contractId,
      contractVersion: result.contractVersion,
      summary,
      storeBytes: summary.tables.reduce((bytes, table) => bytes + table.storeBytes, 0),
      outputChecksum: workbookOutputChecksum(summary, result.contractId, result.contractVersion),
    })
    // All allocations/validation of metadata above occur before changing ownership.
    this.data.set(role, stores)
    this.replace(role, makeSource(role, revision, committed))
  }

  fail(role: SourceRole, operationId: number, issues: readonly ImportIssue[], diagnostics: readonly IssueSummary[], finishedAt: number): void {
    const source = this.snapshot.sources[role]
    const { fileName, fileBytes, startedAt } = this.running(role, operationId)
    const attempt: SourceAttempt = freezeMetadata({
      kind: 'failed', fileName, fileBytes, startedAt, finishedAt,
      issues: structuredClone(issues), diagnostics: structuredClone(diagnostics),
    })
    this.replace(role, makeSource(role, source.revision, source.committed, attempt))
  }

  cancel(role: SourceRole, operationId: number, finishedAt: number): void {
    const source = this.snapshot.sources[role]
    const { fileName, fileBytes, startedAt } = this.running(role, operationId)
    const attempt: SourceAttempt = Object.freeze({ kind: 'cancelled', fileName, fileBytes, startedAt, finishedAt })
    this.replace(role, makeSource(role, source.revision, source.committed, attempt))
  }

  remove(role: SourceRole): void {
    const source = this.snapshot.sources[role]
    this.data.delete(role)
    this.replace(role, makeSource(role, source.revision))
  }

  reset(): void {
    const sources = emptySources()
    for (const role of SOURCE_ROLES) sources[role] = makeSource(role, this.snapshot.sources[role].revision)
    this.data.clear()
    this.publish(makeSnapshot(this.snapshot.generation + 1, sources))
  }

  private running(role: SourceRole, operationId: number): Extract<SourceAttempt, { kind: 'running' }> {
    const attempt = this.snapshot.sources[role].attempt
    if (attempt.kind !== 'running' || attempt.operationId !== operationId) throw new Error('Stale registry operation.')
    return attempt
  }

  private replace(role: SourceRole, source: SourceSnapshot): void {
    this.publish(makeSnapshot(this.snapshot.generation, { ...this.snapshot.sources, [role]: source }))
  }

  private publish(snapshot: RegistrySnapshot): void {
    this.snapshot = snapshot
    // Subscribers must not interfere with a completed transaction or each other.
    // Report observer failures asynchronously, after notifying the other subscribers.
    for (const listener of [...this.listeners]) {
      try { listener() }
      catch (error) { queueMicrotask(() => { throw error }) }
    }
  }
}
