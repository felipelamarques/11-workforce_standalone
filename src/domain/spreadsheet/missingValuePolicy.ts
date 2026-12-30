import type { ColumnSpec } from './types.ts'

export interface ResolvedMissingValuePolicy {
  readonly retainRecord: boolean
  readonly diagnosticSeverity: ColumnSpec['missingValueSeverity'] | undefined
}

export function resolveMissingValuePolicy(
  spec: Pick<ColumnSpec, 'businessRelevant' | 'missingValueSeverity' | 'nullable' | 'required' | 'retainRecordWhenMissing'>,
): ResolvedMissingValuePolicy {
  return {
    retainRecord: spec.retainRecordWhenMissing ??
      (spec.nullable !== false && !(spec.nullable === undefined && spec.required)),
    diagnosticSeverity: spec.businessRelevant === true ? spec.missingValueSeverity : undefined,
  }
}
