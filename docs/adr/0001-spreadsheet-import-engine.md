# ADR 0001 — Spreadsheet import engine

- Status: accepted for the proof of concept (Phase 1, v0.2.0). Not integrated into the product UI.
- Scope: how workbooks are read, validated and normalized in the browser, offline.

## Context

WorkForce Standalone ships as a single HTML file that runs from `file://` with no network access.
Operational data arrives as Excel workbooks that can reach tens of megabytes
(hundreds of megabytes of XML once decompressed). All processing must happen client-side.

## Problem statement

Choose a reader that imports large workbooks without freezing the interface, within a bounded
memory budget, rejecting corrupt or hostile files deterministically and never returning partial
data as a success.

## Functional requirements

- Read `.xlsx` (OOXML) and legacy `.xls` (BIFF) workbooks entirely in a Web Worker.
- Detect the format from content, not from the file name, inside the allowed extensions.
- Validate integrity (CRC-32, declared sizes, ZIP structure) and enforce resource limits on
  actual decompressed bytes.
- Reject DTDs, external relationships, unexpected namespaces and content types.
- Cancel cooperatively and recover without reloading the page.
- Report rejected records explicitly; never fail silently.
- Never evaluate formulas or run macros.

## Alternatives

| Option | Summary |
|---|---|
| SheetJS Dense | Whole workbook parsed synchronously into memory. |
| SheetJS Lean | Same engine with reduced features and a lazy, selective parse. |
| OOXML Streaming | Own ZIP reader, native `DecompressionStream`, `saxes` XML parser, chunked and cooperative. |

## Benchmark evidence

Synthetic data, median of 3 runs, one child process per run. Wall time (s) / peak RSS (MB).

### Node 26 (engine comparison)

| Scenario | SheetJS Dense | SheetJS Lean | OOXML Streaming |
|---|---|---|---|
| Allocation 1x | 15.7 / 1507 | 16.8 / 1383 | 10.6 / 196 |
| Allocation 2x | 27.3 / 2934 | 34.2 / 2538 | 20.1 / 269 |
| Availability 1x | 6.1 / 696 | 7.4 / 636 | 4.5 / 161 |
| Availability 2x | 10.1 / 1229 | 13.5 / 1170 | 7.8 / 177 |
| Sequential 1x | 21.1 / 1590 | 26.6 / 1362 | 14.8 / 221 |
| Sequential 2x | 44.5 / 2921 | 49.5 / 2676 | 28.4 / 268 |

Normalized output checksums are identical across engines for every successful dataset.
Cooperative cancellation takes about 70 ms with OOXML Streaming versus about 5 s with SheetJS
(which cannot yield during a parse). Worker termination takes a few milliseconds.

### Chrome (user-reported manual homologation, `file://`, offline)

Accumulated individual imports of the four operational profiles; this is not a consolidation or
retention benchmark.

| Volume | Availability | Allocation | Overview | De-Para | Total | Records |
|---|---|---|---|---|---|---|
| 1x | 5,256 ms | 12,965 ms | 55 ms | 1,982 ms | 20,258 ms | 524,660 |
| 2x | 10,598 ms | 26,330 ms | 89 ms | 4,174 ms | 41,191 ms | 1,049,320 |

Main-thread drift stayed between 6 and 14 ms in these runs. No record was rejected and all
checksums matched the expected values. One isolated 985 ms drift occurred during a reimport; four
later imports behaved normally (drift 9-14 ms). It was not reproduced and its cause is unknown.

Microsoft Edge: compatibility was reported, but no measurements were recorded.
Browser peak memory was not measured.

## Memory

OOXML Streaming holds roughly 160-270 MB peak RSS in Node versus 0.6-2.9 GB for SheetJS,
because worksheets are never materialized as DOM or object graphs. Shared strings are still
held in memory (bounded by limits) and remain the main memory driver.

## Browser compatibility

Requires `DecompressionStream('deflate-raw')`, Web Workers created from a Blob and
`TextDecoder` with fatal decoding. Manually validated in Chrome. Edge was reported compatible
without measurements.

## Integrity and security

- ZIP: central-directory limits (entries, sizes, ratio), ZIP64 and encryption rejected,
  entry paths validated.
- Actual decompressed bytes are enforced per entry and in total, and CRC-32 is verified.
  A header that understates the size is rejected (`ARCHIVE_LIMIT_EXCEEDED`); SheetJS trusts
  the header.
- XML: strict parsing, DTDs rejected, UTF-8 only, namespaces and content types verified,
  external relationship targets rejected, foreign-namespace subtrees skipped.
- Errors never include cell contents.

## Cancellation

The OOXML reader checks for cancellation per batch. Abort and timeout terminate the Worker,
which is recreated on the next import. Recovery was validated in Chrome (before the concurrency
change below; the modified PoC has not been manually homologated).

Each `WorkerImportClient` runs a single import at a time. A concurrent `analyze()` call is
rejected immediately with `ImportBusyError` and the active import is not affected. The busy
state is released after success, validation failure, cancellation, timeout, worker error or
initialization failure; there is no queue and no automatic retry. Independent client instances
do not share state.

## Extension and signature validation

The allowed extensions are `.xls` and `.xlsx`; any other extension is rejected before the
content is read (`UNSUPPORTED_EXTENSION`). Within the allowed extensions the container is
identified from its signature: an OOXML payload named `.xls` is imported as OOXML, and a
legacy BIFF payload is routed to SheetJS. A valid OOXML file named `.txt` is rejected by
design.

## Fallback policy

There is no automatic fallback to SheetJS after any OOXML integrity, corruption,
resource-limit or parsing failure. Selecting SheetJS for an OOXML file is only possible by
explicit request and bypasses the actual-byte limits.

## Dependency management

`saxes` 6.0.0 (ISC) and its `xmlchars` dependency (MIT) come from the npm registry.
SheetJS CE 0.20.3 (Apache-2.0) is vendored as `vendor/xlsx-0.20.3.tgz`; its digest is pinned in
the lockfile and in `THIRD_PARTY_NOTICES.md`. Vendored packages are not updated by
Dependabot and need manual review.

## Decision

Adopt OOXML Streaming as the primary reader for OOXML workbooks and retain SheetJS for
supported legacy BIFF files. The engine is chosen from the actual container.

The original 50 ms main-thread drift goal is kept. The 10 s (1x) and 20 s (2x)
complete-import goals are optimization targets, not acceptance criteria, and are
deferred to v0.6.0. Sequential imports currently take 14.8 s (1x) and 28.4 s (2x) in Node, and
20.3 s and 41.2 s in Chrome.

## Consequences

- Two readers to maintain, with a single normalization pipeline and shared tests.
- Much lower memory and bounded, deterministic failure modes.
- Slower than the goals for the largest datasets.
- Notices for bundled third-party code must ship with any distributed artifact.

## Phase 2A contract layer

The generic contract layer describes logical workbook tables, required headers, cell nullability,
worksheet aliases and per-field business relevance, missing-value severity and record-retention
policy. Required headers are independent of cell nullability. New business contracts retain
configured missing business values as `null` and report warnings; irrelevant descriptive values
remain `null` without warnings. Import summaries expose read, retained, rejected and distinct
warning-record/occurrence counters. Phase 1 profiles without the new policy metadata retain their
existing cell-validation behavior. Multi-table analysis reuses one opened workbook session and
applies row and actual decompressed-byte limits across the operation. It does not add operational
aliases, classification data, product UI integration or a private-build mechanism.
Overview duplicate warnings use the normalized employee identifier and exact start and end dates.
They preserve all affected records and row references; records are not deduplicated, merged or
selected, and duplicates do not block import. Repeated Allocation rows remain independent records.
The operational mapping workbook uses the Profit Center area mapping exclusively for area
classification; employees with the same mapped Profit Center receive the same area. Employee area
overrides are not part of that contract, and confirmed suggestions are preserved as source data but
are not promoted automatically. A missing Profit Center lookup is distinct from conflicting rows
for a lookup key: future consolidation must use `SemArea-DePara` for a missing mapping and must
block rather than choose arbitrarily when a key has conflicting target areas. Project mapping keys
that resolve to different categories are likewise ambiguous and blocking. Import validation
attributes mapping diagnostics to the mapping workbook and identifies the logical table and source
rows; it does not rewrite or discard repeated mapping records.

### Future aggregation defaults (not implemented)

- No matching availability record yields `0` during future consolidation.
- No matching record for an IC category independently yields `0` for that category.
- A source record with numeric `0` remains distinct from no matching record.
- A missing source cell remains `null` in normalized records. Import does not replace it with zero;
  the zero default applies only to a missing match in the future aggregation layer.

## Known limitations

- Browser peak memory not measured; Edge not measured.
- Simultaneous retention of all four datasets in the browser not tested.
- Consolidation performance not measured; operational configuration and product UI integration remain pending.
- Synthetic fixture validation says nothing about operational spreadsheet compatibility.
- Browser timings are individual imports; integrated sequential processing and consolidation
  are not measured. Node peak RSS is not browser memory.
- An OOXML payload named `.xls` is not a genuine legacy BIFF workbook; BIFF coverage uses
  generated files only.
- Only Chrome was measured; Edge compatibility is user-reported.
- Fixtures are synthetic and may not represent real shared-string distribution.
- Legacy BIFF coverage is limited to generated workbooks.
- Limit values are provisional.
- Unexplained 985 ms drift observation.
- Synthetic generation in the PoC runs on the main thread.

## Future optimization (v0.6.0)

Faster shared-string handling, fewer per-cell allocations, parallel worksheet parsing and
profiling in the browser. Any change must keep the integrity validations.
