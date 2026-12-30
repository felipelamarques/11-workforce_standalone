# Workforce Planning — Standalone Edition

A browser-based workforce planning application designed to
consolidate spreadsheet data, automate reporting, and support
resource allocation analysis through local processing.

## Project Status

**Early development — v0.1.0 foundation**

The initial standalone HTML build has been validated.
Spreadsheet processing, consolidation, and reporting features
are under development.

## Project Overview

Workforce Standalone aims to provide a lightweight and portable
solution for workforce planning and operational data analysis.

The application is designed to execute directly in a web browser,
without requiring a backend server, Python installation,
or desktop executable.

## Planned Features

- Spreadsheet import and validation
- Data normalization and consolidation
- Workforce capacity analysis
- Resource allocation analysis
- Availability analysis
- Monthly reports and indicators
- Interactive dashboards
- Data mapping and transformation
- Excel and CSV export
- Offline operation
- Single-file HTML distribution

## Technology Stack

| Technology | Purpose |
|---|---|
| React | User interface |
| TypeScript | Application and processing logic |
| Vite | Development and build tooling |
| ESLint | Code validation |
| Vite SingleFile | Standalone HTML generation |
| Vitest | Automated testing |
| GitHub Actions | Continuous integration |
| Dependabot | Dependency maintenance |
| CodeQL | Security analysis (GitHub default setup) |

## Architecture

The application follows a client-side architecture.

```text
Spreadsheet files
       |
       v
Import and validation
       |
       v
Data normalization
       |
       v
Consolidation engine
       |
       v
Dashboards and reports
       |
       v
File export
```

All business data is intended to be processed locally
within the user's browser.

### Code layers

Source code is organized in layers with one-way dependencies
(`ui` → `application` → `domain`; `infrastructure` implements
interfaces declared by `application`).

| Layer | Responsibility |
|---|---|
| `src/domain` | Pure business rules and types. No I/O, no React, no spreadsheet library. |
| `src/application` | Use cases and ports (interfaces) that orchestrate domain rules. |
| `src/infrastructure` | Data processing adapters, such as spreadsheet readers and writers. |
| `src/ui` | React components and hooks. No business rules. |

Only `src/domain` exists in v0.1.0; the other layers are introduced
as features are implemented.

## Development

### Prerequisites

- Git
- Node.js 26.x (`engines` in `package.json`, aligned with the CI)
- npm
- Modern web browser (target: current Microsoft Edge and Google Chrome)

### Clone the repository

```bash
git clone https://github.com/felipelamarques/11-workforce_standalone.git
cd 11-workforce_standalone
```

### Install dependencies

```bash
npm ci
```

### Start the development server

```bash
npm run dev
```

### Run code validation

```bash
npm run lint
```

### Run automated tests

```bash
npm test
```

### Generate standalone build

```bash
npm run build
```

## Standalone Execution

The production build generates:

```text
dist/index.html
```

Open this file directly in a compatible web browser.

The HTML interface does not require a running backend server or Node.js
installation on the end-user device. The development branch now provides a
Portuguese import screen with four independently replaceable sources. Data is
retained only in session memory; the Pivot remains disabled pending consolidation.

Offline compatibility will be tested as new features are added.

### Manual Homologation (v0.1.0 build)

| Item | Result |
|---|---|
| Browsers | Microsoft Edge and Google Chrome (current versions) |
| Execution | `dist/index.html` opened directly via `file://` |
| DevTools conditions | Offline mode, Disable cache and Hard Reload enabled |
| Network | No external requests observed |
| Artifact | Single file, `dist/index.html`, 220,021 bytes (about 220 KB) |
| Rendering | Frontend rendered correctly |

Automated checks at homologation: `npm audit` reported 0 vulnerabilities,
lint and typecheck passed, 4/4 unit tests passed, and the build output
contains no `<link>`, external `src`/`href`, `fetch`, `XMLHttpRequest`,
`WebSocket`, `sendBeacon` or dynamic `import()`.

This homologation must be repeated whenever a feature changes the build
output (for example, when a spreadsheet library is added).

## Spreadsheet Import PoC (v0.2.0, Phase 1)

**Status.** The released product (v0.1.0) has no import feature. In the development
branch, Phase 2B integrates the engine into the production HTML through a shared
inline Worker and a four-source session UI. Full browser homologation of the
integrated build, operational schema configuration and consolidation remain pending.
The summary-only PoC remains available separately. The engine decision record is in
[`docs/adr/0001-spreadsheet-import-engine.md`](docs/adr/0001-spreadsheet-import-engine.md).

OOXML (`.xlsx`) workbooks are read by a streaming reader (own ZIP reader, native
`DecompressionStream`, `saxes`); supported legacy BIFF (`.xls`) files are read by SheetJS CE
0.20.3 (vendored in `vendor/`, see `THIRD_PARTY_NOTICES.md`).

**Validation behavior.** Only `.xls` and `.xlsx` extensions are accepted. Within them, the
engine is chosen from the file signature, not the extension (an OOXML payload named `.xls`
is read as OOXML). A valid OOXML payload with any other extension, such as `.txt`, is rejected
by design. There is no automatic fallback to SheetJS after an integrity, corruption,
resource-limit or parsing failure. CRC-32, declared sizes, ZIP structure and actual
decompressed bytes are verified; DTDs and external relationships are rejected; formulas are
never evaluated. Rejected records are counted and reported.

**Offline.** Files are processed locally in a Web Worker; no network access is used.

**Browser compatibility.** The previous PoC build was manually homologated in Chrome via
`file://`; the current build has not been re-homologated. Edge was reported compatible but has
no recorded measurements.

- `src/domain/spreadsheet`: contracts, limits, header detection, generic profiles,
  value normalization and competence helpers (no third-party imports).
- `src/application`: `SpreadsheetReader` port, columnar `RecordStore`, `analyzeSource`.
- `src/infrastructure/spreadsheet`: the only code that imports `xlsx` (magic-byte
  sniffing, ZIP central-directory limits, error mapping).
- `src/infrastructure/worker`: inline Web Worker protocol, handler and client
  (abort/timeout terminate the worker).
- `poc/` and `npm run build:poc`: developer harness, output in `node_modules/.tmp/poc-dist`
  (never part of the product artifact).
- `npm run bench -- all <scale> [dataset...]`: isolated child-process benchmarks with a 4 GiB heap
  cap and a 300 s timeout, using synthetic data written to the OS temp directory.

Profiles are deliberately generic; no proprietary schema, header or data is stored here.
Fixtures are generated in memory or in the OS temp directory.

### Performance summary

Node 26, synthetic data, median of 3 runs; wall time (s) / peak RSS (MB). Full tables,
Chrome measurements and the 50 ms drift analysis are in the ADR.

| Scenario | SheetJS Dense | SheetJS Lean | OOXML Streaming |
|---|---|---|---|
| Allocation 1x | 15.7 / 1507 | 16.8 / 1383 | 10.6 / 196 |
| Allocation 2x | 27.3 / 2934 | 34.2 / 2538 | 20.1 / 269 |
| Sequential 1x | 21.1 / 1590 | 26.6 / 1362 | 14.8 / 221 |
| Sequential 2x | 44.5 / 2921 | 49.5 / 2676 | 28.4 / 268 |

In Chrome, sequential individual imports took about 20.3 s (1x, 524,660 records) and 41.2 s
(2x, 1,049,320 records) with main-thread drift of 6-14 ms, one unexplained 985 ms
observation, zero rejected records and matching checksums. The 10 s / 20 s goals are
optimization targets, not acceptance criteria, and are deferred to v0.6.0; the 50 ms drift goal
is retained. Browser peak memory was not measured.

### Known limitations

- The integrated UI still requires offline browser homologation; operational schema
  configuration and consolidation are pending.
- Browser peak memory, Edge measurements and simultaneous retention of all datasets are not measured.
- Fixtures are synthetic; real shared-string distributions may differ.
- Legacy BIFF coverage is limited to generated workbooks.
- Resource limits are provisional.
- Each worker client runs one import at a time; a concurrent call is rejected with
  `ImportBusyError` (no queue).
- Node peak RSS is not browser memory; synthetic fixtures do not prove operational
  spreadsheet compatibility.
- Vendored SheetJS is not updated by Dependabot.
- Synthetic generation in the PoC runs on the main thread.

### Fixtures, tests and the PoC

```powershell
npm.cmd test                      # automated tests
npm.cmd run build:poc             # PoC at node_modules/.tmp/poc-dist/index.html
node --max-old-space-size=6144 tests/bench/homologationFixtures.ts <new-or-empty-dir>
```

The fixture generator writes synthetic workbooks (four profiles at 1x and 2x, plus invalid-file
cases) and a `manifest.json` with expected row counts and checksums. The destination must not
exist or must be empty and outside the repository; nothing is ever deleted. Without an
argument, a new directory is created under the OS temp directory.
`npm.cmd run bench -- all <scale> [dataset...]` runs isolated child-process benchmarks.

### Manual homologation (Chrome and Edge, `file://`)

Use only synthetic files. Open the built PoC directly from disk, load the generated fixtures,
and with the browser offline confirm: the four profiles import with the manifest's row counts and
checksums; cancellation and a following import work; reimporting the same file works; the
interface stays responsive; empty, truncated, corrupt-CRC and unsupported files are rejected
with a clear error. The previous PoC build was homologated in Chrome; the current build (with the
single-active-import client change) has not been manually homologated yet. Edge is pending.

### Remaining milestones

Application interface, operational schema integration, consolidation, reports, export and
Edge homologation.

## Version Control

The project follows GitHub Flow and Conventional Commits.

- `main`: Stable version
- `feature/*`: New features
- `fix/*`: Bug fixes
- `refactor/*`: Code improvements
- `docs/*`: Documentation
- `chore/*`: Maintenance
- `hotfix/*`: Urgent fixes

Changes are integrated through pull requests using squash merges.

## Security and Data Privacy

- Client-side processing architecture
- No intentional external transmission of imported spreadsheets
- No hardcoded credentials
- Secret Protection and Push Protection
- Dependency vulnerability monitoring
- Real operational data excluded from version control
- Synthetic datasets for public automated tests

No confidential or proprietary datasets are distributed
with this repository.

## Roadmap

- [x] Initialize React and TypeScript
- [x] Configure Vite
- [x] Generate standalone HTML proof of concept
- [x] Configure automated tests
- [x] Configure continuous integration
- [x] Foundation hardening (strict TypeScript, build configuration)
- [ ] Implement application interface
- [x] Implement spreadsheet import engine (proof of concept, not integrated into the UI)
- [ ] Integrate spreadsheet import into the application
- [ ] Implement consolidation engine
- [ ] Implement monthly reports
- [ ] Implement Excel and CSV export
- [ ] Validate complete offline operation
- [ ] Publish stable release v1.0.0

## Author

Felipe Lucas Andrade Marques

GitHub: https://github.com/felipelamarques

### Monthly consolidation

After loading all four sources and confirming the common competence, **Consolidar bases**
builds the 36-column monthly dataset in memory. The selected competence is applied to all
three temporal sources. The generic build uses seven neutral internal-code slots; the
operational build additionally requires the ignored file `private/consolidation.json`.
Example shape (repeat the entry for all seven slots with distinct labels/aliases):

```json
{"internalCategories":[{"label":"IC 1","aliases":["IC 1"]}]}
```

The seven entries must be ordered according to the monthly output contract. Operational
labels and aliases must stay in the ignored private directory; the operational HTML
embeds that configuration and must not be published. The public build embeds no such
configuration. A missing or invalid operational configuration fails the build.

The monthly view is a preview, not yet the Pivot Months report or an export.

The consolidation ignores exact duplicate source rows after the first occurrence.
Distinct Overview rows are preserved. Availability and allocation are joined using
both the normalized employee identifier and the row's Overview date interval.
Other ICs is the residual between scheduled IC hours and the six mapped IC categories.
Negative residuals and overlapping employee intervals are preserved and reported.
