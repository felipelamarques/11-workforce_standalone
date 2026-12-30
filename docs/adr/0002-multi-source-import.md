# ADR 0002 — Multi-source import ownership and lifecycle

- Status: Phase 2B core validated (211 tests); UI integration implemented,
  integrated build and browser homologation pending.
- Scope: session-scoped import of Overview, Allocation, Availability and Mapping.
- The production import UI and the Phase 1 summary-only PoC remain separate.

## Decision

Use one application ImportManager and one WorkerSourceImportPort per session.
The manager takes explicit, configurable WorkbookContracts (generic contracts by
default); it does not choose the legacy profile by name. No operational aliases,
data mappings or classifications are embedded in this implementation.

A SourceRegistry privately owns up to four committed sets of normalized stores.
Its stable, immutable snapshots contain only metadata, not records or original
files. The production UI subscribes via useSyncExternalStore to a single manager
created in the composition root outside React.
Consolidation can access stores through the read-only store interface when
implemented. Import readiness means only that sources are loaded; it does not
prove compatibility across sources or readiness of a report.

Each role has a monotonically increasing successful revision, a committed
source, and a separate attempt. Replacement is atomic after success of the
whole workbook. Failure or cancellation preserves the previous revision,
stores, summary and checksum. Removal only removes that role. Reset clears
all stores and attempts and increments the session generation. Disposal of
the Worker is separate from removal/reset and preserves committed stores.
Operations are global single-flight; operation ID, role, generation and base
revision protect the registry from late responses. No queue or automatic retry.

## Transfer

A versioned, opt-in workbook result includes the existing per-table summaries
and typed-array chunks, string dictionaries and source-row arrays. The
handler calculates existing per-table checksums before moving any buffers.
The Worker posts the buffers in its transfer list, not as copies. The
receiver validates schema projection, required tables, version, shape, lengths,
buffer kinds, record counts and estimated bytes. It adopts those received arrays
directly and does not rebuild string interning maps. Adopted stores cannot
append. String dictionaries are structured-cloned; the Worker and the reader
remain trusted for normalized cell contents (no second full-table scan in the
main thread). Summary-only legacy requests retain their existing response shape.
The whole workbook result must be successful before any stores are transferred.

The source checksum is an unambiguous JSON composition of contract ID, contract
version and sorted pairs of logical table IDs and existing table checksums.
This is intentionally not a cryptographic digest. No legacy checksum algorithm
changes.

## Limits and lifecycle

- Validate file size and extension before reading. The browser adapter uses
  FileReader with cancellation; the source port uses the existing Worker client
  and transfers the input buffer. Same 256 MiB per-file limit and workbook
  limits; no reader integrity/routing changes.
- Worker cancellation, timeout and message-decoding failures terminate the
  Worker; the next import can create it again. The source port defaults to the
  existing PoC's 120-second timeout, configurable at construction.
- Store only normalized records and small metadata; no persistence, network,
  File objects or original file buffers in the registry. A replacement keeps its
  previous store until committed. External consumers should not keep outdated
  store references beyond the needed operation.
- Aggregate bytes are the sum of existing estimates, not total process/heap
  memory. This excludes, for example, JavaScript object overhead. No arbitrary
  new aggregate limit is introduced pending real browser measurements.

## Validation and remaining work

Unit tests cover typed-array ownership, optional columns, metadata snapshots,
all four roles, isolated replacement, failure, cancellation, reset, removal,
stale responses, size/extension checks, timeout and Worker recovery. Integration
tests exercise the real handler/readers/adapter with synthetic workbooks and
structured-clone transfer semantics in-process. Block B adds the approved layout structure, Portuguese labels, accessible
selection and drag-and-drop, source diagnostics, cancellation, replacement,
removal and confirmed session reset. The production artifact includes the
third-party notices and license texts. The UI unit/render tests do not replace
real browser interaction testing. Integrated browser Worker behavior, peak
memory, regression suite/build of the UI and the operational private contracts
still require validation/integration. The report and consolidation remain
disabled. No release version or Git settings are changed.
