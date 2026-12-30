import type { SourceRole } from '../../domain/sources/sourceRole.ts'
import { SOURCE_ROLES } from '../../domain/sources/sourceRole.ts'
import type { CommittedSource, RegistrySnapshot, SourceSnapshot } from '../../application/sources/SourceRegistry.ts'
import type { IssueCode, SpreadsheetFormat } from '../../domain/spreadsheet/types.ts'

export const SOURCE_LABELS: Readonly<Record<SourceRole, string>> = {
  overview: 'Visão Geral',
  allocation: 'Alocação',
  availability: 'Disponibilidade',
  mapping: 'De-Para',
}

const numbers = new Intl.NumberFormat('pt-BR')

export const formatCount = (value: number): string => numbers.format(value)

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return formatCount(bytes) + ' B'
  const unit = bytes >= 1024 ** 2 ? 'MiB' : 'KiB'
  const divisor = unit === 'MiB' ? 1024 ** 2 : 1024
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(bytes / divisor) + ' ' + unit
}

export function formatName(format: SpreadsheetFormat): string {
  const labels: Record<SpreadsheetFormat, string> = {
    xlsx: 'XLSX', 'xls-ooxml': 'XLS (OOXML)', 'xls-biff': 'XLS (BIFF)',
  }
  return labels[format]
}

export function countSource(source: CommittedSource | null) {
  const totals = { read: 0, retained: 0, rejected: 0, warnings: 0 }
  for (const table of source?.summary.tables ?? []) {
    totals.read += table.recordsRead
    totals.retained += table.recordsRetained
    totals.rejected += table.recordsRejected
    totals.warnings += table.warningOccurrences
  }
  return totals
}

export function countSession(snapshot: RegistrySnapshot) {
  const totals = { read: 0, retained: 0, rejected: 0, warnings: 0 }
  for (const role of SOURCE_ROLES) {
    const source = countSource(snapshot.sources[role].committed)
    totals.read += source.read
    totals.retained += source.retained
    totals.rejected += source.rejected
    totals.warnings += source.warnings
  }
  return totals
}

export function presentSource(source: SourceSnapshot): { label: string; tone: 'neutral' | 'progress' | 'success' | 'warning' | 'error' } {
  switch (source.status) {
    case 'empty': return { label: 'Aguardando arquivo', tone: 'neutral' }
    case 'importing': return { label: 'Importando', tone: 'progress' }
    case 'replacing': return { label: 'Substituindo', tone: 'progress' }
    case 'failed': return { label: 'Falha na importação', tone: 'error' }
    case 'cancelled': return { label: 'Cancelado', tone: 'neutral' }
    case 'ready': {
      const totals = countSource(source.committed)
      return totals.rejected || totals.warnings
        ? { label: 'Importado com ressalvas', tone: 'warning' }
        : { label: 'Importado', tone: 'success' }
    }
  }
}

export const TABLE_LABELS: Readonly<Record<string, string>> = {
  overview: 'Visão Geral', allocation: 'Alocação', availability: 'Disponibilidade',
  'area-mapping': 'Mapeamento de áreas', 'project-mapping': 'Mapeamento de projetos',
  'confirmed-suggestions': 'Sugestões confirmadas',
}

const issues: Record<IssueCode, string> = {
  EMPTY_FILE: 'Arquivo vazio',
  FILE_TOO_LARGE: 'Arquivo acima do limite',
  UNSUPPORTED_EXTENSION: 'Extensão não suportada',
  UNSUPPORTED_FORMAT: 'Formato de planilha não suportado',
  EXTENSION_MISMATCH: 'Extensão e formato diferentes',
  CORRUPT_FILE: 'Arquivo inválido ou corrompido',
  PASSWORD_PROTECTED: 'Arquivo protegido por senha',
  ARCHIVE_LIMIT_EXCEEDED: 'Limite de segurança do arquivo excedido',
  ZIP64_UNSUPPORTED: 'Formato ZIP64 não suportado',
  RESOURCE_EXHAUSTED: 'Limite de recursos atingido',
  TOO_MANY_SHEETS: 'Número de abas acima do limite',
  NO_SHEETS: 'Nenhuma aba encontrada',
  COLUMN_LIMIT_EXCEEDED: 'Limite de colunas excedido',
  ROW_LIMIT_EXCEEDED: 'Limite de linhas excedido',
  SCHEMA_NOT_FOUND: 'Estrutura esperada não encontrada',
  AMBIGUOUS_SHEET: 'Identificação de aba ambígua',
  AMBIGUOUS_TABLE: 'Identificação de tabela ambígua',
  AMBIGUOUS_HEADER: 'Cabeçalho ambíguo',
  MISSING_REQUIRED_TABLE: 'Tabela obrigatória ausente',
  EMPTY_REQUIRED_TABLE: 'Tabela obrigatória vazia',
  MISSING_REQUIRED_COLUMN: 'Coluna obrigatória ausente',
  DUPLICATE_BUSINESS_KEY: 'Chave de negócio duplicada',
  CONFLICTING_MAPPING: 'Mapeamento conflitante',
  UNKNOWN_CATEGORY: 'Categoria desconhecida',
  INVALID_CONFIGURATION: 'Configuração inválida',
  INVALID_COMPETENCE: 'Competência inválida',
  MISSING_VALUE: 'Valor ausente',
  INVALID_DATE: 'Data inválida',
  INVALID_NUMBER: 'Número inválido',
  INVALID_ID: 'Identificador inválido',
  INVALID_TEXT: 'Texto inválido',
  CELL_ERROR: 'Erro na célula',
  CELL_TOO_LONG: 'Limite de texto da célula excedido',
  READ_FAILED: 'Não foi possível concluir a leitura',
}

export const issueLabel = (code: IssueCode): string => issues[code] ?? code
