export const SOURCE_ROLES = ['overview', 'allocation', 'availability', 'mapping'] as const
export type SourceRole = typeof SOURCE_ROLES[number]
