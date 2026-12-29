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

The initial HTML interface does not require a running
backend server or Node.js installation on the end-user device.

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
- [ ] Implement spreadsheet import
- [ ] Implement consolidation engine
- [ ] Implement monthly reports
- [ ] Implement Excel and CSV export
- [ ] Validate complete offline operation
- [ ] Publish stable release v1.0.0

## Author

Felipe Lucas Andrade Marques

GitHub: https://github.com/felipelamarques
